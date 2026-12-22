import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  useCallback,
  type TouchEvent as ReactTouchEvent,
} from "react";
import { cn } from "./utils/cn";
import { smartAISearch, generateAICustomQuestion, assessEntryEmotion, generateSearchIndex } from "./aiService";

type MoodId = "happy" | "depressed" | "sleepy" | "angry" | "romantic" | "crazy" | "meh";
type Screen = "home" | "entry" | "view" | "year" | "ai";
type SyncState = "locked" | "loading" | "ready" | "saving" | "saved" | "error";
type DriveStatus = "disconnected" | "connecting" | "connected" | "syncing" | "synced" | "error";

type GoogleTokenClient = {
  requestAccessToken: (options?: { prompt?: string }) => void;
};
type GoogleGlobal = {
  accounts: {
    oauth2: {
      initTokenClient: (config: {
        client_id: string;
        scope: string;
        callback: (response: { access_token: string; error?: string }) => void;
      }) => GoogleTokenClient;
      revoke: (token: string, callback: () => void) => void;
    };
  };
};
type EntryMode = "edit" | "view";

type MoodOption = {
  id: MoodId;
  label: string;
  color: string;
  glow: string;
  description: string;
};

type Attachment = {
  id: string;
  name: string;
  type: string;
  size: number;
  dataUrl: string;
  addedAt: string;
};

type DiaryEntry = {
  id: string;
  date: string;
  title: string;
  mood: MoodId;
  bodyHtml: string;
  dailyWin: string;
  attachments: Attachment[];
  createdAt: string;
  updatedAt: string;
  aiAssessment?: string;
  aiSearchIndex?: string;
  aiSearchIndexHash?: string;
  aiSearchIndexStatus?: "pending" | "indexed" | "failed";
  aiSearchIndexError?: string;
};

type SearchIndexingState = {
  isIndexing: boolean;
  indexed: number;
  pending: number;
  failed: number;
  total: number;
  message: string;
};

type VaultData = {
  version: 1;
  updatedAt: string;
  entries: DiaryEntry[];
  /** Records found in the vault file that couldn't be turned into entries (no usable date).
   *  Kept verbatim and written back on every save so nothing is ever silently dropped. */
  orphans?: unknown[];
};

type VaultVersion = { sha: string; date: string; message: string };

type GitHubConfig = {
  owner: string;
  repo: string;
  branch: string;
  path: string;
  token: string;
};

type EncryptedVaultFile = {
  kind: "moonlit-diary-encrypted-vault";
  version: 1;
  crypto: {
    name: "AES-GCM";
    kdf: "PBKDF2";
    hash: "SHA-256";
    iterations: number;
    salt: string;
    iv: string;
  };
  payload: string;
};

type DraftEntry = {
  dateKey: string;
  title: string;
  mood: MoodId;
  bodyHtml: string;
  dailyWin: string;
  attachments: Attachment[];
  savedAt: string;
};

const CONFIG_STORAGE_KEY = "moonlit-diary-github-config-v1";
const DRAFT_STORAGE_KEY = "moonlit-diary-draft-v1";
const ASSESSMENT_CACHE_KEY = "moonlit-diary-assessment-cache-v1";
const PBKDF2_ITERATIONS = 210_000;
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_BACKUP_FILE_NAME = "Moonlit Diary Backup.txt";
const DRIVE_FILE_ID_STORAGE_KEY = "moonlit-diary-drive-file-id";

const DEFAULT_CONFIG: GitHubConfig = {
  owner: "",
  repo: "",
  branch: "main",
  path: "data/moonlit-diary-vault.json",
  token: "",
};

const MAX_FILE_SIZE_BYTES = 500 * 1024 * 1024;

const MOODS: MoodOption[] = [
  {
    id: "happy",
    label: "Happy",
    color: "#f8c74a",
    glow: "rgba(248, 199, 74, 0.42)",
    description: "Bright, grateful, energized",
  },
  {
    id: "depressed",
    label: "Depressed",
    color: "#5da8ff",
    glow: "rgba(93, 168, 255, 0.36)",
    description: "Heavy, quiet, low battery",
  },
  {
    id: "sleepy",
    label: "Sleepy",
    color: "#a78bfa",
    glow: "rgba(167, 139, 250, 0.4)",
    description: "Slow, soft, tired mind",
  },
  {
    id: "angry",
    label: "Angry",
    color: "#ff5b6c",
    glow: "rgba(255, 91, 108, 0.38)",
    description: "Hot, restless, intense",
  },
  {
    id: "romantic",
    label: "Romantic",
    color: "#ff7ac8",
    glow: "rgba(255, 122, 200, 0.42)",
    description: "Tender, dreamy, connected",
  },
  {
    id: "crazy",
    label: "Crazyy",
    color: "#33e0a1",
    glow: "rgba(51, 224, 161, 0.45)",
    description: "Wild, hyper, unpredictable",
  },
  { id: "meh", label: "Meh", color: "#9ca3af", glow: "rgba(156, 163, 175, 0.35)", description: 'mild, just "okay"' },
];

const MOOD_BY_ID = MOODS.reduce<Record<MoodId, MoodOption>>(
  (acc, mood) => {
    acc[mood.id] = mood;
    return acc;
  },
  {} as Record<MoodId, MoodOption>,
);

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const SEMANTIC_DICTIONARY: Record<string, string[]> = {
  beach: ["ocean", "sea", "waves", "sand", "coast", "shore", "water", "vacation", "island"],
  alex: ["friend", "buddy", "partner", "mate", "brother"],
  work: ["project", "office", "meeting", "boss", "task", "deadline", "coding", "client"],
  fitness: ["gym", "workout", "run", "training", "exercise", "health", "lift"],
  happy: ["glad", "joy", "awesome", "great", "excited", "wonderful", "smiled"],
  stressed: ["overwhelmed", "tired", "busy", "heavy", "anxious", "pressure"],
};

interface AIResponseRendererProps {
  text: string;
  onDateClick: (isoDateStr: string) => void;
  allowedDates?: Set<string>;
}

function parseReadableDateToISO(day: string, monthName: string, year: string): string | null {
  const months: Record<string, string> = {
    january: "01",
    jan: "01",
    february: "02",
    feb: "02",
    march: "03",
    mar: "03",
    april: "04",
    apr: "04",
    may: "05",
    june: "06",
    jun: "06",
    july: "07",
    jul: "07",
    august: "08",
    aug: "08",
    september: "09",
    sep: "09",
    sept: "09",
    october: "10",
    oct: "10",
    november: "11",
    nov: "11",
    december: "12",
    dec: "12",
  };
  const month = months[monthName.toLowerCase().trim()];
  if (!month) return null;
  const maxDays = new Date(parseInt(year), parseInt(month), 0).getDate();
  const dayNum = Math.min(parseInt(day), maxDays);
  if (!dayNum || dayNum < 1) return null;
  return `${year}-${month}-${String(dayNum).padStart(2, "0")}`;
}

export function AIResponseRenderer({ text, onDateClick, allowedDates }: AIResponseRendererProps) {
  // Matches THREE possible date phrasings the AI might use, so no format variant
  // silently falls through unlinked: "17th july 2026" (day-month-year), "july 17, 2026"
  // (month-day-year), and bare ISO "2026-07-17".
  const dateRegex =
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-zA-Z]+)\s+(\d{4})\b|\b([a-zA-Z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b|\b(\d{4})-(\d{2})-(\d{2})\b/gi;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIndex = 0;

  while ((match = dateRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<span key={`text-${keyIndex++}`}>{text.slice(lastIndex, match.index)}</span>);
    }
    const rawReadableDate = match[0];
    let isoDate: string | null = null;
    if (match[1] && match[2] && match[3]) {
      isoDate = parseReadableDateToISO(match[1], match[2], match[3]); // day month year
    } else if (match[4] && match[5] && match[6]) {
      isoDate = parseReadableDateToISO(match[5], match[4], match[6]); // month day, year
    } else if (match[7] && match[8] && match[9]) {
      isoDate = `${match[7]}-${match[8]}-${match[9]}`; // already ISO
    }
    if (isoDate && (!allowedDates || allowedDates.has(isoDate))) {
      parts.push(
        <button
          key={`date-${keyIndex++}`}
          onClick={() => onDateClick(isoDate!)}
          className="inline-block font-bold text-cyan-400 hover:text-cyan-300 hover:underline mx-0.5 align-baseline transition-colors cursor-pointer"
          style={{
            background: "none",
            border: "none",
            padding: 0,
            font: "inherit",
            color: "#22d3ee",
            fontWeight: "bold",
            cursor: "pointer",
            textDecoration: "underline",
          }}
          title={`Click to open entry for ${isoDate}`}
        >
          {rawReadableDate}
        </button>,
      );
    } else {
      parts.push(<span key={`date-${keyIndex++}`}>{rawReadableDate}</span>);
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push(<span key={`text-${keyIndex++}`}>{text.slice(lastIndex)}</span>);
  }
  return <>{parts.length > 0 ? parts : text}</>;
}

/* ==========================================================================
 MAIN APP
 ========================================================================== */
function createSearchIndexContentHash(entry: Pick<DiaryEntry, "date" | "title" | "bodyHtml"> & { dailyWin?: string }) {
  const source = JSON.stringify({
    date: entry.date,
    title: entry.title,
    body: entry.bodyHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    dailyWin: entry.dailyWin ?? "",
  });
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function hasCurrentSearchIndex(entry: DiaryEntry) {
  if (typeof entry.aiSearchIndex !== "string" || !entry.aiSearchIndex.trim() || !entry.aiSearchIndexHash) {
    return false;
  }
  return entry.aiSearchIndexHash === createSearchIndexContentHash(entry);
}

function hasWrittenContent(bodyHtml: string) {
  return bodyHtml.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim().length > 0;
}

function needsSearchIndex(entry: DiaryEntry) {
  if (!hasWrittenContent(entry.bodyHtml)) return false; // nothing to index
  return !hasCurrentSearchIndex(entry);
}

function createSearchIndexingState(entries: DiaryEntry[]): SearchIndexingState {
  const indexable = entries.filter((e) => hasWrittenContent(e.bodyHtml));
  const total = indexable.length;
  const indexed = indexable.filter(hasCurrentSearchIndex).length;
  const failed = indexable.filter((e) => needsSearchIndex(e) && e.aiSearchIndexStatus === "failed").length;
  const pending = Math.max(total - indexed - failed, 0);
  const firstError = indexable.find(
    (e) => needsSearchIndex(e) && e.aiSearchIndexStatus === "failed" && e.aiSearchIndexError,
  )?.aiSearchIndexError;
  return {
    isIndexing: false,
    indexed,
    pending,
    failed,
    total,
    message:
      failed > 0
        ? `${failed} ${failed === 1 ? "entry needs" : "entries need"} retry${firstError ? ` - ${firstError}` : ""}`
        : pending > 0
          ? `${pending} ${pending === 1 ? "entry" : "entries"} waiting to index`
          : "All entries indexed",
  };
}

export default function App() {
  const storedConfig = useMemo(loadStoredConfig, []);
  const todayKey = useMemo(() => dateToKey(new Date()), []);
  const [config, setConfig] = useState<GitHubConfig | null>(storedConfig);
  const [passphrase, setPassphrase] = useState("");
  const [vault, setVault] = useState<VaultData>(() => createEmptyVault());
  const [, setRemoteSha] = useState<string | null>(null);
  // Always-current copies for async code. persistVault used to read remoteSha from the render
  // it was created in, so a background save (e.g. the indexer) could use a stale sha and fail
  // with a GitHub 409 conflict.
  const remoteShaRef = useRef<string | null>(null);
  const knownEntryCountRef = useRef(0);
  const retryHandledRef = useRef(0);
  const [showRecovery, setShowRecovery] = useState(false);
  const [syncState, setSyncState] = useState<SyncState>("locked");
  const [syncError, setSyncError] = useState("");
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [screen, setScreen] = useState<Screen>("home");
  const [selectedDate, setSelectedDate] = useState(todayKey);
  const [editingDate, setEditingDate] = useState(todayKey);
  const [viewingDate, setViewingDate] = useState(todayKey);
  const [visibleMonth, setVisibleMonth] = useState(() => keyToDate(todayKey));
  const [yearView, setYearView] = useState(() => keyToDate(todayKey).getFullYear());
  const [lightboxAttachments, setLightboxAttachments] = useState<Attachment[] | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const [showMonthYearPicker, setShowMonthYearPicker] = useState(false);
  const [assessmentCache, setAssessmentCache] = useState<Record<string, string>>(() => loadAssessmentCache());
  const [driveStatus, setDriveStatus] = useState<DriveStatus>("disconnected");
  const [driveError, setDriveError] = useState("");
  const [driveLastSynced, setDriveLastSynced] = useState<string | null>(null);
  const [showDrivePanel, setShowDrivePanel] = useState(false);
  const [gisReady, setGisReady] = useState(false);
  const driveTokenRef = useRef<string | null>(null);
  const driveTokenClientRef = useRef<GoogleTokenClient | null>(null);
  const [indexRetryNonce, setIndexRetryNonce] = useState(0);
  const [searchIndexingState, setSearchIndexingState] = useState<SearchIndexingState>(() =>
    createSearchIndexingState([]),
  );

  const entryByDate = useMemo(() => {
    const map = new Map<string, DiaryEntry>();
    vault.entries.forEach((entry) => map.set(entry.date, entry));
    return map;
  }, [vault.entries]);

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return;
    let cancelled = false;
    function tryInit() {
      const google = (window as unknown as { google?: GoogleGlobal }).google;
      if (!google?.accounts?.oauth2) return false;
      driveTokenClientRef.current = google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID as string,
        scope: DRIVE_SCOPE,
        callback: (response) => {
          if (response.error) {
            setDriveStatus("error");
            setDriveError(response.error);
            return;
          }
          driveTokenRef.current = response.access_token;
          setDriveStatus("connected");
          setDriveError("");
        },
      });
      setGisReady(true);
      return true;
    }
    if (!tryInit()) {
      const interval = window.setInterval(() => {
        if (cancelled) return;
        if (tryInit()) window.clearInterval(interval);
      }, 300);
      return () => {
        cancelled = true;
        window.clearInterval(interval);
      };
    }
  }, []);

  function connectDrive() {
    if (!GOOGLE_CLIENT_ID) {
      setDriveStatus("error");
      setDriveError("Google Client ID isn't configured for this deployment yet.");
      return;
    }
    if (!driveTokenClientRef.current) {
      setDriveStatus("error");
      setDriveError("Google sign-in is still loading - try again in a moment.");
      return;
    }
    setDriveStatus("connecting");
    setDriveError("");
    driveTokenClientRef.current.requestAccessToken({ prompt: driveTokenRef.current ? "" : "consent" });
  }

  function disconnectDrive() {
    const google = (window as unknown as { google?: GoogleGlobal }).google;
    if (driveTokenRef.current && google?.accounts?.oauth2) {
      google.accounts.oauth2.revoke(driveTokenRef.current, () => {});
    }
    driveTokenRef.current = null;
    setDriveStatus("disconnected");
    setDriveError("");
  }

  async function syncDriveBackup(nextVault: VaultData) {
    if (!driveTokenRef.current) return;
    setDriveStatus("syncing");
    try {
      const text = buildDriveBackupText(nextVault);
      await upsertDriveBackupFile(driveTokenRef.current, text);
      setDriveStatus("synced");
      setDriveError("");
      setDriveLastSynced(new Date().toISOString());
    } catch (error) {
      const message = getErrorMessage(error);
      if (message.includes("401")) {
        driveTokenRef.current = null;
        setDriveStatus("disconnected");
        setDriveError("Your Google Drive session expired - reconnect to keep backing up.");
      } else {
        setDriveStatus("error");
        setDriveError(message);
      }
    }
  }

  function updateRemoteSha(sha: string | null) {
    remoteShaRef.current = sha;
    setRemoteSha(sha);
  }

  async function unlockVault(nextConfig: GitHubConfig, nextPassphrase: string, rememberConfig: boolean) {
    const cleanedConfig = normalizeConfig(nextConfig);
    setSyncError("");
    setSyncState("loading");
    try {
      if (!cleanedConfig.owner || !cleanedConfig.repo || !cleanedConfig.branch || !cleanedConfig.path) {
        throw new Error("Add your GitHub owner, repo, branch, and vault file path.");
      }
      if (!cleanedConfig.token) {
        throw new Error("Add a GitHub token with Contents read and write access.");
      }
      if (!nextPassphrase.trim()) {
        throw new Error("Add the passphrase that unlocks your diary vault.");
      }
      const remote = await fetchGitHubVaultFile(cleanedConfig);
      let nextVault = createEmptyVault();
      let nextSha = remote.sha;
      if (remote.exists && remote.text.trim()) {
        nextVault = await openVaultText(remote.text, nextPassphrase);
      } else if (remote.exists) {
        throw new Error("The vault file exists on GitHub but came back empty. Nothing was changed - try again.");
      } else {
        // Previously this silently created a brand-new EMPTY vault whenever the file wasn't found,
        // so a wrong repo/branch/path (or an expired token scoped to another repo) looked exactly
        // like "I logged in but all my entries are gone". Now the user has to confirm.
        const confirmed = window.confirm(
          `No vault file was found at:\n${cleanedConfig.owner}/${cleanedConfig.repo} (branch ${cleanedConfig.branch})\n${cleanedConfig.path}\n\n` +
            "If you already have a diary, the details above are wrong - press Cancel and fix them.\n\n" +
            "Press OK only if you want to start a brand-new, empty diary at this location.",
        );
        if (!confirmed) {
          throw new Error(
            "No vault file found at that location, so nothing was created. Check owner, repo, branch and file path.",
          );
        }
        const encrypted = await encryptVault(nextVault, nextPassphrase);
        const created = await putGitHubVaultFile(
          cleanedConfig,
          encrypted,
          null,
          "Create encrypted Moonlit Diary vault",
        );
        nextSha = created.sha;
      }
      if (rememberConfig) {
        localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cleanedConfig));
      } else {
        localStorage.removeItem(CONFIG_STORAGE_KEY);
      }
      setConfig(cleanedConfig);
      setPassphrase(nextPassphrase);
      setVault(nextVault);
      knownEntryCountRef.current = nextVault.entries.length;
      updateRemoteSha(nextSha);
      setSyncState("ready");
      setIsUnlocked(true);
      setScreen("home");
    } catch (error) {
      setSyncState("error");
      setSyncError(getErrorMessage(error));
    }
  }

  async function reloadVault() {
    if (!config || !passphrase) return;
    setSyncError("");
    setSyncState("loading");
    try {
      const remote = await fetchGitHubVaultFile(config);
      if (!remote.exists || !remote.text.trim()) {
        throw new Error("The vault file was not found on GitHub.");
      }
      const nextVault = await openVaultText(remote.text, passphrase);
      setVault(nextVault);
      knownEntryCountRef.current = nextVault.entries.length;
      updateRemoteSha(remote.sha);
      setSyncState("ready");
    } catch (error) {
      setSyncState("error");
      setSyncError(getErrorMessage(error));
    }
  }

  async function persistVault(nextVault: VaultData, commitMessage: string) {
    if (!config || !passphrase) {
      throw new Error("Unlock your GitHub vault before saving.");
    }
    setSyncError("");
    // Safety net: a normal save adds or edits entries, and a delete removes exactly one. If a save
    // would shrink the vault by more than that, something is wrong (stale/partial load) - refuse
    // instead of overwriting the real data with a smaller file.
    if (nextVault.entries.length < knownEntryCountRef.current - 1) {
      const message =
        `Save blocked: it would shrink your vault from ${knownEntryCountRef.current} to ${nextVault.entries.length} entries. ` +
        "Press Sync to reload the vault from GitHub before saving anything.";
      setSyncState("error");
      setSyncError(message);
      throw new Error(message);
    }
    setSyncState("saving");
    try {
      const encrypted = await encryptVault(nextVault, passphrase);
      const saved = await putGitHubVaultFile(config, encrypted, remoteShaRef.current, commitMessage);
      setVault(nextVault);
      knownEntryCountRef.current = nextVault.entries.length;
      updateRemoteSha(saved.sha);
      setSyncState("saved");
    } catch (error) {
      setSyncState("error");
      setSyncError(getErrorMessage(error));
      throw error;
    }
  }

  /** Adds entries recovered from an older GitHub version of the vault file. Only entries for
   *  dates that are MISSING from the current vault are added - nothing existing is overwritten. */
  async function restoreEntries(missing: DiaryEntry[], label: string) {
    const known = new Set(vault.entries.map((entry) => entry.date));
    const toAdd = missing.filter((entry) => !known.has(entry.date));
    if (toAdd.length === 0) return;
    const nextVault: VaultData = {
      ...vault,
      updatedAt: new Date().toISOString(),
      entries: [...vault.entries, ...toAdd].sort((a, b) => a.date.localeCompare(b.date)),
    };
    await persistVault(nextVault, `Restore ${toAdd.length} diary ${toAdd.length === 1 ? "entry" : "entries"} from ${label}`);
  }

  /** Reactive indexer: runs whenever entries change (new saves, edits, or a manual
   *  retry via indexRetryNonce). Uses a content hash per entry so an edited entry
   *  automatically gets re-indexed, not just brand-new ones. Indexes sequentially
   *  through the existing Groq-backed generateSearchIndex (with its queue/retry/
   *  backoff already built in).
   *
   *  IMPORTANT: this effect depends on vault.entries, so it must NEVER call setVault
   *  mid-loop - doing so changes vault.entries, which re-triggers this same effect,
   *  which cancels the in-flight run and restarts it, forever interrupting itself
   *  before any entry finishes. Progress is reflected via searchIndexingState only
   *  (not a dependency here), and the vault is committed once, after the batch. */
  useEffect(() => {
    if (!isUnlocked || !config || !passphrase || vault.entries.length === 0) return;
    if (syncState === "loading" || syncState === "saving") return;

    // "Retry failed" is a ONE-SHOT request. It used to be `indexRetryNonce > 0`, which stayed true
    // forever after the first click, so any entry that failed again re-triggered this effect,
    // re-called the AI and re-committed to GitHub in an endless loop.
    const includeFailedEntries = indexRetryNonce > retryHandledRef.current;
    const entriesToIndex = vault.entries.filter((entry) => {
      if (!needsSearchIndex(entry)) return false;
      return includeFailedEntries || entry.aiSearchIndexStatus !== "failed";
    });

    if (entriesToIndex.length === 0) {
      if (includeFailedEntries) retryHandledRef.current = indexRetryNonce;
      setSearchIndexingState(createSearchIndexingState(vault.entries));
      return;
    }

    let isCancelled = false;

    async function runIndexing() {
      let nextEntries = vault.entries.map((entry) => ({ ...entry }));
      let completed = 0;

      setSearchIndexingState({
        ...createSearchIndexingState(nextEntries),
        isIndexing: true,
        message: `Indexing diary memory 0/${entriesToIndex.length}`,
      });

      for (const entry of entriesToIndex) {
        if (isCancelled) return;
        const contentHash = createSearchIndexContentHash(entry);
        try {
          const index = await generateSearchIndex(entry);
          nextEntries = nextEntries.map((item) =>
            item.id === entry.id
              ? {
                  ...item,
                  aiSearchIndex: index || undefined,
                  aiSearchIndexHash: index ? contentHash : undefined,
                  aiSearchIndexStatus: index ? ("indexed" as const) : ("failed" as const),
                  aiSearchIndexError: index ? undefined : "Indexing returned no result.",
                }
              : item,
          );
        } catch (error) {
          nextEntries = nextEntries.map((item) =>
            item.id === entry.id
              ? {
                  ...item,
                  aiSearchIndex: undefined,
                  aiSearchIndexHash: undefined,
                  aiSearchIndexStatus: "failed" as const,
                  aiSearchIndexError: getErrorMessage(error),
                }
              : item,
          );
        }

        if (isCancelled) return;
        completed += 1;
        // Only touch the status pill here - NOT vault.entries - so this effect can't
        // re-trigger itself mid-batch (see note above).
        setSearchIndexingState({
          ...createSearchIndexingState(nextEntries),
          isIndexing: completed < entriesToIndex.length,
          message: `Indexing diary memory ${completed}/${entriesToIndex.length}`,
        });
      }

      if (isCancelled) return;

      if (includeFailedEntries) retryHandledRef.current = indexRetryNonce;
      const finalVault: VaultData = { ...vault, updatedAt: new Date().toISOString(), entries: nextEntries };
      setSearchIndexingState(createSearchIndexingState(nextEntries));
      setVault(finalVault);
      try {
        await persistVault(finalVault, "Update AI diary search indexes");
      } catch (error) {
        console.error("Background index save failed:", error);
      }
    }

    runIndexing();
    return () => {
      isCancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, indexRetryNonce, isUnlocked, passphrase, syncState, vault.entries]);

  function openLightbox(attachments: Attachment[], startIndex: number) {
    setLightboxAttachments(attachments);
    setLightboxIndex(startIndex);
  }
  function closeLightbox() {
    setLightboxAttachments(null);
    setLightboxIndex(0);
  }
  function goToPrevLightboxItem() {
    if (!lightboxAttachments) return;
    setLightboxIndex((prev) => (prev > 0 ? prev - 1 : lightboxAttachments.length - 1));
  }
  function goToNextLightboxItem() {
    if (!lightboxAttachments) return;
    setLightboxIndex((prev) => (prev < lightboxAttachments.length - 1 ? prev + 1 : 0));
  }

  async function saveEntry(entry: DiaryEntry) {
    clearDraft(entry.date);
    const entries = vault.entries.filter((item) => item.date !== entry.date);
    const nextVault: VaultData = {
      ...vault,
      updatedAt: new Date().toISOString(),
      entries: [...entries, entry].sort((a, b) => a.date.localeCompare(b.date)),
    };
    setVault(nextVault);
    setSelectedDate(entry.date);
    setVisibleMonth(keyToDate(entry.date));
    setScreen("home");
    persistVault(nextVault, `Save diary entry for ${entry.date}`)
      .then(() => syncDriveBackup(nextVault))
      .catch((error) => {
        console.error("Background save failed:", error);
      });
  }

  async function deleteEntry(dateKey: string) {
    clearDraft(dateKey);
    const nextVault: VaultData = {
      ...vault,
      updatedAt: new Date().toISOString(),
      entries: vault.entries.filter((entry) => entry.date !== dateKey),
    };
    setVault(nextVault);
    setSelectedDate(dateKey);
    setVisibleMonth(keyToDate(dateKey));
    setScreen("home");
    persistVault(nextVault, `Delete diary entry for ${dateKey}`)
      .then(() => syncDriveBackup(nextVault))
      .catch((error) => {
        console.error("Background delete failed:", error);
      });
  }

  function openEntry(dateKey: string) {
    setEditingDate(dateKey);
    setSelectedDate(dateKey);
    setVisibleMonth(keyToDate(dateKey));
    setScreen("entry");
  }

  function openViewEntry(dateKey: string) {
    setViewingDate(dateKey);
    setSelectedDate(dateKey);
    setVisibleMonth(keyToDate(dateKey));
    setScreen("view");
  }

  function lockVault() {
    setVault(createEmptyVault());
    setPassphrase("");
    updateRemoteSha(null);
    knownEntryCountRef.current = 0;
    setShowRecovery(false);
    setSyncState("locked");
    setSyncError("");
    setIsUnlocked(false);
    setScreen("home");
  }

  if (!isUnlocked) {
    return (
      <UnlockScreen
        initialConfig={config ?? DEFAULT_CONFIG}
        syncState={syncState}
        syncError={syncError}
        onUnlock={unlockVault}
      />
    );
  }

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#03040a] text-slate-100">
      <AmbientBackdrop />
      <div className="relative z-10 mx-auto flex min-h-screen w-full max-w-7xl flex-col px-4 py-5 sm:px-6 lg:px-8">
        <TopBar
          syncState={syncState}
          currentScreen={screen}
          onHome={() => setScreen("home")}
          onYear={() => {
            setYearView(keyToDate(selectedDate).getFullYear());
            setScreen("year");
          }}
          onAIScreen={() => setScreen("ai")}
          onNewEntry={() => openEntry(todayKey)}
          onSync={reloadVault}
          onLock={lockVault}
          driveStatus={driveStatus}
          onOpenDrivePanel={() => setShowDrivePanel(true)}
        />
        {syncError ? <SyncError message={syncError} /> : null}
        <VaultStatusBar
          config={config}
          entryCount={vault.entries.length}
          orphanCount={vault.orphans?.length ?? 0}
          onOpenRecovery={() => setShowRecovery(true)}
        />
        <main className="flex-1 pb-8">
          {screen === "home" ? (
            <HomeView
              entryByDate={entryByDate}
              selectedDate={selectedDate}
              visibleMonth={visibleMonth}
              onSelectDate={setSelectedDate}
              onVisibleMonthChange={setVisibleMonth}
              onOpenEntry={openEntry}
              onOpenViewEntry={openViewEntry}
              onShowMonthYearPicker={() => setShowMonthYearPicker(true)}
            />
          ) : null}
          {screen === "entry" ? (
            <EntryEditor
              key={editingDate}
              dateKey={editingDate}
              entry={entryByDate.get(editingDate)}
              entryByDate={entryByDate}
              syncState={syncState}
              assessmentCache={assessmentCache}
              onUpdateAssessmentCache={(date, label) => {
                setAssessmentCache((prev) => {
                  const next = { ...prev, [date]: label };
                  saveAssessmentCache(next);
                  return next;
                });
              }}
              onBack={() => setScreen("home")}
              onSave={saveEntry}
              onDelete={deleteEntry}
              onOpenLightbox={openLightbox}
            />
          ) : null}
          {screen === "view" ? (
            <ViewEntryScreen
              key={`view-${viewingDate}`}
              dateKey={viewingDate}
              entry={entryByDate.get(viewingDate)}
              assessmentCache={assessmentCache}
              onBack={() => setScreen("home")}
              onSwitchToEdit={() => openEntry(viewingDate)}
              onOpenLightbox={openLightbox}
            />
          ) : null}
          {screen === "year" ? (
            <YearPixelsView
              year={yearView}
              entryByDate={entryByDate}
              onYearChange={setYearView}
              onBack={() => setScreen("home")}
              onOpenEntry={openEntry}
            />
          ) : null}
          {screen === "ai" ? (
            <AIIntelligenceView
              entries={vault.entries}
              entryByDate={entryByDate}
              onJumpToEntry={(dateKey) => openEntry(dateKey)}
              indexingState={searchIndexingState}
              onRetryIndexing={() => setIndexRetryNonce((value) => value + 1)}
            />
          ) : null}
        </main>
      </div>
      {showRecovery && config ? (
        <VaultRecoveryPanel
          config={config}
          passphrase={passphrase}
          currentEntries={vault.entries}
          onRestore={restoreEntries}
          onClose={() => setShowRecovery(false)}
        />
      ) : null}
      {lightboxAttachments ? (
        <LightboxViewer
          attachments={lightboxAttachments}
          currentIndex={lightboxIndex}
          onClose={closeLightbox}
          onPrev={goToPrevLightboxItem}
          onNext={goToNextLightboxItem}
        />
      ) : null}
      {showMonthYearPicker ? (
        <MonthYearPicker
          month={visibleMonth.getMonth()}
          year={visibleMonth.getFullYear()}
          onConfirm={(month, year) => {
            const newDate = new Date(year, month, 1);
            setVisibleMonth(newDate);
            setShowMonthYearPicker(false);
          }}
          onCancel={() => setShowMonthYearPicker(false)}
        />
      ) : null}
      {showDrivePanel ? (
        <DriveBackupPanel
          status={driveStatus}
          error={driveError}
          lastSynced={driveLastSynced}
          configured={Boolean(GOOGLE_CLIENT_ID)}
          gisReady={gisReady}
          onConnect={connectDrive}
          onDisconnect={disconnectDrive}
          onSyncNow={() => syncDriveBackup(vault)}
          onClose={() => setShowDrivePanel(false)}
        />
      ) : null}
    </div>
  );
}

/* ==========================================================================
 VAULT STATUS + RECOVERY
 ========================================================================== */
function VaultStatusBar({
  config,
  entryCount,
  orphanCount,
  onOpenRecovery,
}: {
  config: GitHubConfig | null;
  entryCount: number;
  orphanCount: number;
  onOpenRecovery: () => void;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-slate-500">
      <span>
        {entryCount} {entryCount === 1 ? "entry" : "entries"} loaded
        {config ? ` from ${config.path} (${config.branch})` : ""}
        {orphanCount > 0 ? ` - ${orphanCount} unreadable ${orphanCount === 1 ? "record" : "records"} kept safe` : ""}
      </span>
      <button
        type="button"
        onClick={onOpenRecovery}
        className="underline decoration-dotted underline-offset-4 transition hover:text-cyan-200"
      >
        Missing entries? Recover an older version
      </button>
    </div>
  );
}

type VersionCheck =
  | { status: "checking" }
  | { status: "error"; message: string }
  | { status: "ok"; entries: DiaryEntry[] };

function VaultRecoveryPanel({
  config,
  passphrase,
  currentEntries,
  onRestore,
  onClose,
}: {
  config: GitHubConfig;
  passphrase: string;
  currentEntries: DiaryEntry[];
  onRestore: (entries: DiaryEntry[], label: string) => Promise<void>;
  onClose: () => void;
}) {
  const [versions, setVersions] = useState<VaultVersion[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [checks, setChecks] = useState<Record<string, VersionCheck>>({});
  const [restoringSha, setRestoringSha] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetchVaultHistory(config)
      .then((list) => {
        if (!cancelled) setVersions(list);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(getErrorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [config]);

  const currentDates = useMemo(() => new Set(currentEntries.map((entry) => entry.date)), [currentEntries]);

  async function checkVersion(version: VaultVersion) {
    setChecks((prev) => ({ ...prev, [version.sha]: { status: "checking" } }));
    try {
      const text = await fetchVaultTextAtCommit(config, version.sha);
      const old = await openVaultText(text, passphrase);
      setChecks((prev) => ({ ...prev, [version.sha]: { status: "ok", entries: old.entries } }));
    } catch (error) {
      setChecks((prev) => ({ ...prev, [version.sha]: { status: "error", message: getErrorMessage(error) } }));
    }
  }

  async function restore(version: VaultVersion, entries: DiaryEntry[]) {
    setRestoringSha(version.sha);
    setNotice("");
    try {
      await onRestore(entries, version.sha.slice(0, 7));
      setNotice(`Restored ${entries.length} ${entries.length === 1 ? "entry" : "entries"} from version ${version.sha.slice(0, 7)}.`);
    } catch (error) {
      setNotice(`Restore failed: ${getErrorMessage(error)}`);
    } finally {
      setRestoringSha(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-3xl border border-white/10 bg-slate-950 p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs uppercase tracking-[0.3em] text-cyan-200/50">Recovery</p>
            <h2 className="text-xl font-semibold text-white">Older versions of your vault</h2>
            <p className="mt-1 text-sm text-slate-400">
              Every save is a GitHub commit, so earlier copies of your diary still exist. Check a version to see
              what it contains, then restore only the entries your current vault is missing. Nothing that
              exists now is overwritten.
            </p>
          </div>
          <button type="button" onClick={onClose} className="round-button shrink-0">
            Close
          </button>
        </div>

        {notice ? (
          <p className="mt-3 rounded-xl border border-cyan-300/20 bg-cyan-500/10 px-3 py-2 text-sm text-cyan-100">{notice}</p>
        ) : null}

        <div className="mt-4 space-y-3 overflow-y-auto pr-1">
          {loadError ? <SyncError message={loadError} compact /> : null}
          {!versions && !loadError ? <p className="text-sm text-slate-400">Loading history...</p> : null}
          {versions && versions.length === 0 ? (
            <p className="text-sm text-slate-400">No earlier versions were found for this file.</p>
          ) : null}
          {versions?.map((version, index) => {
            const check = checks[version.sha];
            const missing =
              check?.status === "ok" ? check.entries.filter((entry) => !currentDates.has(entry.date)) : [];
            return (
              <div key={version.sha} className="rounded-2xl border border-white/10 bg-black/30 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">{version.message || "(no message)"}</p>
                    <p className="text-xs text-slate-500">
                      {version.date ? new Date(version.date).toLocaleString() : "unknown date"} - {version.sha.slice(0, 7)}
                      {index === 0 ? " - latest" : ""}
                    </p>
                  </div>
                  {!check || check.status === "error" ? (
                    <button type="button" onClick={() => checkVersion(version)} className="round-button">
                      Check
                    </button>
                  ) : null}
                </div>
                {check?.status === "checking" ? <p className="mt-2 text-xs text-slate-400">Opening this version...</p> : null}
                {check?.status === "error" ? <p className="mt-2 text-xs text-rose-200">{check.message}</p> : null}
                {check?.status === "ok" ? (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-slate-300">
                      {check.entries.length} {check.entries.length === 1 ? "entry" : "entries"} in this version -{" "}
                      {missing.length} not in your current vault
                    </p>
                    {missing.length > 0 ? (
                      <button
                        type="button"
                        disabled={restoringSha !== null}
                        onClick={() => restore(version, missing)}
                        className="round-button border-cyan-300/30 bg-cyan-400/10 text-cyan-100"
                      >
                        {restoringSha === version.sha ? "Restoring..." : `Restore ${missing.length}`}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
 UNLOCK SCREEN
 ========================================================================== */
function UnlockScreen({
  initialConfig,
  syncState,
  syncError,
  onUnlock,
}: {
  initialConfig: GitHubConfig;
  syncState: SyncState;
  syncError: string;
  onUnlock: (config: GitHubConfig, passphrase: string, rememberConfig: boolean) => Promise<void>;
}) {
  const [draftConfig, setDraftConfig] = useState(initialConfig);
  const [passphrase, setPassphrase] = useState("");
  const [rememberConfig, setRememberConfig] = useState(true);
  const isLoading = syncState === "loading" || syncState === "saving";

  function updateConfig(field: keyof GitHubConfig, value: string) {
    setDraftConfig((current) => ({ ...current, [field]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await onUnlock(draftConfig, passphrase, rememberConfig);
  }

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#02030a] text-slate-100">
      <AmbientBackdrop />
      <main className="relative z-10 mx-auto grid min-h-screen w-full max-w-7xl items-center gap-10 px-5 py-10 lg:grid-cols-[0.95fr_1.05fr] lg:px-10">
        <section className="animate-screen-in space-y-8">
          <div className="inline-flex items-center gap-3 rounded-full border border-white/10 bg-white/[0.04] px-4 py-2 text-sm text-cyan-100/80 shadow-2xl shadow-cyan-950/30 backdrop-blur-xl">
            <span className="h-2 w-2 rounded-full bg-cyan-300 shadow-[0_0_18px_rgba(103,232,249,0.9)]" />
            Encrypted GitHub file diary
          </div>
          <div className="space-y-5">
            <p className="text-sm uppercase tracking-[0.55em] text-fuchsia-200/50">Moonlit</p>
            <h1 className="max-w-3xl text-6xl font-semibold tracking-[-0.08em] text-white sm:text-7xl lg:text-8xl">
              Ekansh's journal.
            </h1>
            <p className="max-w-2xl text-lg leading-8 text-slate-300/80">
              Friends might talk behind your back or betray you or may break your trust, but a diary never will
            </p>
          </div>
          <div className="grid max-w-2xl gap-3 text-sm text-slate-300/75 sm:grid-cols-3">
            <div className="rounded-3xl border border-white/10 bg-white/[0.035] p-4 backdrop-blur-xl">
              <p className="text-cyan-100">Face card</p>
              <p className="mt-2 text-slate-400">
                A good face card gets you in the room; standard character keeps you there.
              </p>
            </div>
            <div className="rounded-3xl border border-white/10 bg-white/[0.035] p-4 backdrop-blur-xl">
              <p className="text-cyan-100">Victim Card</p>
              <p className="mt-2 text-slate-400">
                Stop playing the victim card in a story you have the power to rewrite
              </p>
            </div>
            <div className="rounded-3xl border border-white/10 bg-white/[0.035] p-4 backdrop-blur-xl">
              <p className="text-cyan-100">Sympathy Card</p>
              <p className="mt-2 text-slate-400">The blame card shifts the fault, but it never solves the problem.</p>
            </div>
          </div>
        </section>
        <section className="animate-float-in rounded-[2rem] border border-white/10 bg-slate-950/70 p-5 shadow-2xl shadow-black/50 backdrop-blur-2xl sm:p-7">
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-2">
              <p className="text-sm uppercase tracking-[0.35em] text-cyan-200/50">Vault access</p>
              <h2 className="text-3xl font-semibold tracking-tight text-white">Open your GitHub diary file</h2>
              <p className="text-sm leading-6 text-slate-400">
                Your diary entries and attachments are encrypted before they are saved to the GitHub file below. The
                passphrase is (name)@(bday)(username no.)
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="GitHub owner">
                <input
                  value={draftConfig.owner}
                  onChange={(event) => updateConfig("owner", event.target.value)}
                  placeholder="your-username"
                  className="field-input"
                />
              </Field>
              <Field label="Repository">
                <input
                  value={draftConfig.repo}
                  onChange={(event) => updateConfig("repo", event.target.value)}
                  placeholder="my-diary-repo"
                  className="field-input"
                />
              </Field>
              <Field label="Branch">
                <input
                  value={draftConfig.branch}
                  onChange={(event) => updateConfig("branch", event.target.value)}
                  placeholder="main"
                  className="field-input"
                />
              </Field>
              <Field label="Vault file path">
                <input
                  value={draftConfig.path}
                  onChange={(event) => updateConfig("path", event.target.value)}
                  placeholder="data/moonlit-diary-vault.json"
                  className="field-input"
                />
              </Field>
            </div>
            <Field label="GitHub token">
              <input
                type="password"
                value={draftConfig.token}
                onChange={(event) => updateConfig("token", event.target.value)}
                placeholder="Fine-grained token with Contents read/write"
                className="field-input"
              />
            </Field>
            <Field label="Diary passphrase">
              <input
                type="password"
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
                placeholder="Only this opens the encrypted vault"
                className="field-input"
              />
            </Field>
            <label className="flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.035] px-4 py-3 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={rememberConfig}
                onChange={(event) => setRememberConfig(event.target.checked)}
                className="h-4 w-4 accent-cyan-300"
              />
              Remember GitHub details on this device. Diary data still stays in the GitHub vault file.
            </label>
            {syncError ? <SyncError message={syncError} compact /> : null}
            <button
              type="submit"
              disabled={isLoading}
              className="group relative w-full overflow-hidden rounded-2xl bg-cyan-200 px-5 py-4 text-sm font-semibold uppercase tracking-[0.26em] text-slate-950 shadow-2xl shadow-cyan-500/25 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="relative z-10">{isLoading ? "Opening vault..." : "Unlock diary"}</span>
              <span className="absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/60 to-transparent transition duration-700 group-hover:translate-x-full" />
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}

/* ==========================================================================
 TOP BAR
 ========================================================================== */
function TopBar({
  syncState,
  currentScreen,
  onHome,
  onYear,
  onAIScreen,
  onNewEntry,
  onSync,
  onLock,
  driveStatus,
  onOpenDrivePanel,
}: {
  syncState: SyncState;
  currentScreen: Screen;
  onHome: () => void;
  onYear: () => void;
  onAIScreen: () => void;
  onNewEntry: () => void;
  onSync: () => void;
  onLock: () => void;
  driveStatus: DriveStatus;
  onOpenDrivePanel: () => void;
}) {
  return (
    <header className="mb-5 flex flex-col gap-4 rounded-[1.8rem] border border-white/10 bg-white/[0.035] px-4 py-4 shadow-2xl shadow-black/30 backdrop-blur-2xl sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <button type="button" onClick={onHome} className="group flex items-center gap-4 text-left">
        <span className="relative grid h-12 w-12 place-items-center overflow-hidden rounded-2xl border border-cyan-200/20 bg-cyan-200/10 shadow-[0_0_40px_rgba(34,211,238,0.18)]">
          <span className="absolute h-9 w-9 rounded-full bg-cyan-300/20 blur-xl transition group-hover:bg-fuchsia-300/25" />
          <span className="relative h-5 w-5 rounded-full border border-cyan-100/70 bg-slate-950 shadow-[inset_6px_0_0_rgba(255,255,255,0.75)]" />
        </span>
        <span>
          <span className="block text-xs uppercase tracking-[0.38em] text-cyan-100/50">Moonlit</span>
          <span className="block text-2xl font-semibold tracking-[-0.04em] text-white">Diary Vault</span>
        </span>
      </button>
      <div className="flex flex-wrap items-center gap-2">
        <SyncBadge state={syncState} />
        <button
          type="button"
          onClick={onHome}
          className={cn("nav-button", currentScreen === "home" && "bg-white/10 text-white")}
        >
          Calendar
        </button>
        <button
          type="button"
          onClick={onAIScreen}
          className={cn(
            "nav-button relative overflow-hidden group",
            currentScreen === "ai" && "bg-cyan-500/10 border-cyan-400/30 text-cyan-200",
          )}
        >
          <span className="absolute inset-0 bg-gradient-to-r from-cyan-500/10 to-fuchsia-500/10 opacity-50" />
          <span className="relative flex items-center gap-1">AI Hub</span>
        </button>
        <button
          type="button"
          onClick={onYear}
          className={cn("nav-button", currentScreen === "year" && "bg-white/10 text-white")}
        >
          Year in pixels
        </button>
        <button type="button" onClick={onNewEntry} className="nav-button-primary">
          New entry
        </button>
        <button type="button" onClick={onSync} className="nav-button">
          Sync
        </button>
        <button
          type="button"
          onClick={onOpenDrivePanel}
          className={cn(
            "nav-button relative flex items-center gap-2",
            driveStatus === "connected" || driveStatus === "synced" ? "text-emerald-200/90" : "",
          )}
        >
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              driveStatus === "synced" || driveStatus === "connected"
                ? "bg-emerald-400"
                : driveStatus === "syncing" || driveStatus === "connecting"
                  ? "bg-amber-300 animate-pulse"
                  : driveStatus === "error"
                    ? "bg-rose-400"
                    : "bg-white/30",
            )}
          />
          Backup
        </button>
        <button type="button" onClick={onLock} className="nav-button text-rose-300/80 hover:bg-rose-500/10">
          Lock
        </button>
      </div>
    </header>
  );
}

function SyncBadge({ state }: { state: SyncState }) {
  const labelByState: Record<SyncState, string> = {
    locked: "Locked",
    loading: "Loading",
    ready: "Ready",
    saving: "Saving",
    saved: "Saved",
    error: "Needs attention",
  };
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-black/20 px-3 py-2 text-xs font-medium uppercase tracking-[0.22em] text-slate-300">
      <span
        className={cn(
          "h-2 w-2 rounded-full",
          state === "error" ? "bg-rose-400" : "bg-cyan-300",
          state === "loading" || state === "saving" ? "animate-pulse" : "",
        )}
      />
      {labelByState[state]}
    </span>
  );
}

/* ==========================================================================
 HOME VIEW - Calendar + Selected day panel + View Entry button
 ========================================================================== */
function HomeView({
  entryByDate,
  selectedDate,
  visibleMonth,
  onSelectDate,
  onVisibleMonthChange,
  onOpenEntry,
  onOpenViewEntry,
  onShowMonthYearPicker,
}: {
  entryByDate: Map<string, DiaryEntry>;
  selectedDate: string;
  visibleMonth: Date;
  onSelectDate: (dateKey: string) => void;
  onVisibleMonthChange: (date: Date) => void;
  onOpenEntry: (dateKey: string) => void;
  onOpenViewEntry: (dateKey: string) => void;
  onShowMonthYearPicker: () => void;
}) {
  const selectedEntry = entryByDate.get(selectedDate);
  const monthEntries = [...entryByDate.values()].filter((entry) => {
    const date = keyToDate(entry.date);
    return date.getFullYear() === visibleMonth.getFullYear() && date.getMonth() === visibleMonth.getMonth();
  });
  const monthLabel = MONTH_NAMES[visibleMonth.getMonth()];
  const yearLabel = visibleMonth.getFullYear();
  const hasDraft = useMemo(() => {
    const draft = loadDraft(selectedDate);
    return (
      draft !== null &&
      (draft.title.trim() || draft.bodyHtml.trim() || draft.dailyWin.trim() || draft.attachments.length > 0)
    );
  }, [selectedDate]);

  // Manual #tags extracted from the entry body
  const entryTags = useMemo(() => {
    if (!selectedEntry) return [];
    return extractManualTags(selectedEntry.bodyHtml, selectedEntry.title);
  }, [selectedEntry]);

  return (
    <section className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="animate-screen-in rounded-[2rem] border border-white/10 bg-slate-950/60 p-4 shadow-2xl shadow-black/40 backdrop-blur-2xl sm:p-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-3">
            <p className="text-sm uppercase tracking-[0.5em] text-cyan-200/50">Monthly calendar</p>
            <button
              type="button"
              onClick={onShowMonthYearPicker}
              className="group flex items-baseline gap-4 text-left transition hover:opacity-90"
              aria-label="Open month and year picker"
            >
              <h1 className="text-5xl font-semibold tracking-[-0.07em] text-white sm:text-7xl group-hover:text-cyan-100 transition">
                {monthLabel}
              </h1>
              <span className="text-xl text-slate-400 group-hover:text-cyan-200 transition flex items-center gap-2">
                {yearLabel}
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="opacity-70 group-hover:opacity-100"
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </span>
            </button>
            <p className="max-w-2xl text-sm leading-6 text-slate-400">
              Pick a day, write your entry, and the calendar marks it with the saved mood color.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onVisibleMonthChange(addMonths(visibleMonth, -1))}
              className="round-button"
              aria-label="Previous month"
            >
              Prev
            </button>
            <button
              type="button"
              onClick={() => onVisibleMonthChange(keyToDate(dateToKey(new Date())))}
              className="round-button"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => onVisibleMonthChange(addMonths(visibleMonth, 1))}
              className="round-button"
              aria-label="Next month"
            >
              Next
            </button>
          </div>
        </div>
        <MonthlyCalendar
          visibleMonth={visibleMonth}
          selectedDate={selectedDate}
          entryByDate={entryByDate}
          onSelectDate={(dateKey) => {
            onSelectDate(dateKey);
            const date = keyToDate(dateKey);
            if (date.getMonth() !== visibleMonth.getMonth() || date.getFullYear() !== visibleMonth.getFullYear()) {
              onVisibleMonthChange(date);
            }
          }}
          onOpenEntry={onOpenEntry}
        />
      </div>
      <aside className="animate-float-in space-y-4">
        <section className="rounded-[2rem] border border-white/10 bg-white/[0.045] p-5 shadow-2xl shadow-black/30 backdrop-blur-2xl">
          <p className="text-xs uppercase tracking-[0.35em] text-cyan-100/50">Selected day</p>
          <h2 className="mt-3 text-2xl font-semibold tracking-tight text-white">{formatDateLong(selectedDate)}</h2>
          {selectedEntry ? (
            <div className="mt-5 space-y-4">
              <div className="flex flex-wrap gap-2 items-center">
                <MoodChip mood={selectedEntry.mood} />
                {selectedEntry.aiAssessment ? (
                  <span className="text-xs px-2.5 py-1 rounded-full bg-cyan-500/10 text-cyan-300/90 border border-cyan-400/20">
                    {selectedEntry.aiAssessment}
                  </span>
                ) : null}
              </div>
              <div>
                <p className="text-xs uppercase tracking-[0.25em] text-slate-500">Title</p>
                <p className="mt-2 text-xl font-semibold text-white">{selectedEntry.title}</p>
              </div>
              {entryTags.length > 0 ? (
                <div>
                  <p className="text-xs uppercase tracking-[0.25em] text-slate-500 mb-1.5">Tags</p>
                  <div className="flex flex-wrap gap-1.5">
                    {entryTags.map((t) => (
                      <span
                        key={t}
                        className="text-xs px-2.5 py-1 rounded-md bg-cyan-500/10 border border-cyan-400/20 text-cyan-200"
                      >
                        #{t}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
              <div>
                <p className="text-xs uppercase tracking-[0.25em] text-slate-500">Daily win</p>
                <p className="mt-2 leading-6 text-slate-300">{selectedEntry.dailyWin || "No daily win added yet."}</p>
              </div>
              <p className="line-clamp-4 text-sm leading-6 text-slate-400">
                {htmlToText(selectedEntry.bodyHtml) || "Entry body is empty."}
              </p>
              <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-black/20 px-4 py-3 text-sm text-slate-400">
                <span>
                  {selectedEntry.attachments.length} attachment{selectedEntry.attachments.length === 1 ? "" : "s"}
                </span>
                <span>{formatBytes(totalAttachmentBytes(selectedEntry.attachments))}</span>
              </div>
            </div>
          ) : hasDraft ? (
            <div className="mt-5 space-y-4">
              <div className="rounded-3xl border border-amber-300/20 bg-amber-500/10 p-4">
                <p className="text-sm text-amber-100/90 flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-300 inline-block" />
                  You have an unsaved draft for this day
                </p>
              </div>
              <button
                type="button"
                onClick={() => onOpenEntry(selectedDate)}
                className="mt-2 w-full nav-button-primary justify-center py-4 bg-gradient-to-r from-amber-500/20 to-orange-500/20 border-amber-400/30 hover:from-amber-500/30 hover:to-orange-500/30"
              >
                Continue Editing Draft
              </button>
            </div>
          ) : (
            <div className="mt-5 rounded-3xl border border-dashed border-white/15 bg-black/20 p-5 text-sm leading-6 text-slate-400">
              No entry yet. Make this day visible in your calendar by saving a mood and a few lines.
            </div>
          )}
          {selectedEntry ? (
            <div className="mt-5 grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => onOpenViewEntry(selectedDate)}
                className="w-full nav-button justify-center py-3.5"
              >
                View entry
              </button>
              <button
                type="button"
                onClick={() => onOpenEntry(selectedDate)}
                className="w-full nav-button-primary justify-center py-3.5"
              >
                Edit entry
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onOpenEntry(selectedDate)}
              className="mt-5 w-full nav-button-primary justify-center py-4"
            >
              {hasDraft ? "Continue draft" : "Write entry"}
            </button>
          )}
        </section>
        <section className="rounded-[2rem] border border-white/10 bg-white/[0.035] p-5 backdrop-blur-2xl">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-xs uppercase tracking-[0.35em] text-cyan-100/50">This month</p>
              <p className="mt-2 text-3xl font-semibold tracking-tight text-white">{monthEntries.length}</p>
            </div>
            <p className="max-w-[10rem] text-right text-sm leading-6 text-slate-400">
              written day{monthEntries.length === 1 ? "" : "s"} saved to GitHub
            </p>
          </div>
        </section>
        <MoodLegend />
      </aside>
    </section>
  );
}

/* ==========================================================================
 MONTHLY CALENDAR
 ========================================================================== */
function MonthlyCalendar({
  visibleMonth,
  selectedDate,
  entryByDate,
  onSelectDate,
  onOpenEntry,
}: {
  visibleMonth: Date;
  selectedDate: string;
  entryByDate: Map<string, DiaryEntry>;
  onSelectDate: (dateKey: string) => void;
  onOpenEntry: (dateKey: string) => void;
}) {
  const cells = buildMonthCells(visibleMonth);
  const todayKey = dateToKey(new Date());
  return (
    <div className="mt-8">
      <div className="grid grid-cols-7 gap-2 px-1 text-center text-xs font-semibold uppercase tracking-[0.2em] text-slate-500 sm:gap-3">
        {WEEKDAYS.map((day) => (
          <span key={day}>{day}</span>
        ))}
      </div>
      <div className="mt-3 grid grid-cols-7 gap-2 sm:gap-3">
        {cells.map((cell) => {
          const entry = entryByDate.get(cell.dateKey);
          const mood = entry ? MOOD_BY_ID[entry.mood] : null;
          const isSelected = cell.dateKey === selectedDate;
          const isToday = cell.dateKey === todayKey;
          const hasDraft = !entry && loadDraft(cell.dateKey) !== null;
          return (
            <button
              key={cell.dateKey}
              type="button"
              onClick={() => onSelectDate(cell.dateKey)}
              onDoubleClick={() => onOpenEntry(cell.dateKey)}
              className={cn(
                "group relative aspect-square overflow-hidden rounded-[1.35rem] border text-left transition duration-300",
                cell.inCurrentMonth
                  ? "border-white/10 bg-white/[0.035] hover:bg-white/[0.07]"
                  : "border-white/[0.04] bg-white/[0.015] text-slate-600",
                isSelected
                  ? "scale-[1.02] border-cyan-200/70 bg-cyan-100/10 shadow-[0_0_40px_rgba(34,211,238,0.18)]"
                  : "",
                isToday ? "ring-1 ring-fuchsia-200/40" : "",
              )}
              style={isSelected && mood ? { boxShadow: `0 0 44px ${mood.glow}` } : undefined}
            >
              <span className="absolute inset-x-3 top-3 flex items-center justify-between">
                <span className={cn("text-lg font-medium", cell.inCurrentMonth ? "text-slate-200" : "text-slate-600")}>
                  {cell.day}
                </span>
                {isToday ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-fuchsia-300 shadow-[0_0_12px_rgba(244,114,182,0.9)]" />
                ) : null}
              </span>
              {entry ? (
                <span
                  className="absolute bottom-3 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full transition duration-300 group-hover:scale-150"
                  style={{ backgroundColor: mood?.color, boxShadow: `0 0 18px ${mood?.glow}` }}
                />
              ) : hasDraft ? (
                <span
                  className="absolute bottom-3 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full bg-amber-400/60 shadow-[0_0_12px_rgba(251,191,36,0.5)] transition duration-300 group-hover:scale-150 animate-pulse"
                  title="Unsaved draft"
                />
              ) : null}
              {entry ? (
                <span
                  className="absolute inset-x-3 bottom-8 hidden truncate text-xs text-slate-400 opacity-0 transition group-hover:block group-hover:opacity-100 lg:block"
                  title={entry.title}
                >
                  {entry.title}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ==========================================================================
 ENTRY EDITOR - manual #tags, real LLM-based emotion assessment
 ========================================================================== */
function EntryEditor({
  dateKey,
  entry,
  entryByDate,
  syncState,
  assessmentCache,
  onUpdateAssessmentCache,
  onBack,
  onSave,
  onDelete,
  onOpenLightbox,
}: {
  dateKey: string;
  entry?: DiaryEntry;
  entryByDate: Map<string, DiaryEntry>;
  syncState: SyncState;
  assessmentCache: Record<string, string>;
  onUpdateAssessmentCache: (dateKey: string, label: string) => void;
  onBack: () => void;
  onSave: (entry: DiaryEntry) => Promise<void>;
  onDelete: (dateKey: string) => Promise<void>;
  onOpenLightbox: (attachments: Attachment[], startIndex: number) => void;
}) {
  const existingDraft = useMemo(() => loadDraft(dateKey), [dateKey]);
  const [title, setTitle] = useState(existingDraft?.title ?? entry?.title ?? "");
  const [mood, setMood] = useState<MoodId>(existingDraft?.mood ?? entry?.mood ?? "happy");
  const [bodyHtml, setBodyHtml] = useState(existingDraft?.bodyHtml ?? entry?.bodyHtml ?? "");
  const [dailyWin, setDailyWin] = useState(existingDraft?.dailyWin ?? entry?.dailyWin ?? "");
  const [attachments, setAttachments] = useState<Attachment[]>(existingDraft?.attachments ?? entry?.attachments ?? []);
  const [localError, setLocalError] = useState("");
  const [isWorking, setIsWorking] = useState(false);
  const [aiPrompt, setAIPrompt] = useState<string | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [lastSavedDraft, setLastSavedDraft] = useState<string>("");
  const [aiAssessment, setAiAssessment] = useState<string>(assessmentCache[dateKey] ?? entry?.aiAssessment ?? "");
  const [isAssessing, setIsAssessing] = useState(false);

  const isSaving = syncState === "saving" || isWorking;
  const activeMood = MOOD_BY_ID[mood];
  const autoSaveIntervalRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Known tags across ALL entries - powers the #tag dropdown
  const knownTags = useMemo(() => {
    const set = new Set<string>();
    entryByDate.forEach((e) => {
      extractManualTags(e.bodyHtml, e.title).forEach((t) => set.add(t));
    });
    return Array.from(set).sort();
  }, [entryByDate]);

  // Tags extracted from the current entry's body - drives the chip display
  const currentTags = useMemo(() => extractManualTags(bodyHtml, title), [bodyHtml, title]);

  const currentDraftState = JSON.stringify({ title, mood, bodyHtml, dailyWin, attachments });
  useEffect(() => {
    setHasUnsavedChanges(currentDraftState !== lastSavedDraft);
  }, [currentDraftState, lastSavedDraft]);

  useEffect(() => {
    setLastSavedDraft(currentDraftState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    autoSaveIntervalRef.current = setTimeout(() => {
      const draft: DraftEntry = {
        dateKey,
        title,
        mood,
        bodyHtml,
        dailyWin,
        attachments,
        savedAt: new Date().toISOString(),
      };
      saveDraft(draft);
      setLastSavedDraft(currentDraftState);
      setHasUnsavedChanges(false);
    }, 1000);
    return () => {
      if (autoSaveIntervalRef.current) {
        clearTimeout(autoSaveIntervalRef.current);
      }
    };
  }, [dateKey, title, mood, bodyHtml, dailyWin, attachments, hasUnsavedChanges, currentDraftState]);

  // AI Emotion Assessment - debounced LLM call, result cached per-entry
  useEffect(() => {
    const plain = htmlToText(bodyHtml).trim();
    if (plain.length < 8) {
      setAiAssessment("");
      return;
    }

    const cached = assessmentCache[dateKey];
    if (cached) setAiAssessment(cached); // show cache instantly

    const handle = setTimeout(async () => {
      setIsAssessing(true);
      try {
        const label = await assessEntryEmotion({ title, bodyHtml, date: dateKey });
        // Only overwrite if we got a real human label (not the unavailable sentinel)
        if (label && label.trim() && label !== "AI unavailable") {
          setAiAssessment(label);
          onUpdateAssessmentCache(dateKey, label);
        }
      } finally {
        setIsAssessing(false);
      }
    }, 1500); // 1.5s debounce while typing

    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodyHtml, title, dateKey]);

  async function triggerAIPrompt() {
    setAIPrompt("Consulting your timeline memory...");
    try {
      const allEntries = Array.from(entryByDate.values());
      const customQuestion = await generateAICustomQuestion(allEntries);
      setAIPrompt(customQuestion);
    } catch (err) {
      setAIPrompt("What's on your mind today? Tell me how your day went.");
    }
  }

  async function handleSave() {
    setLocalError("");
    setIsWorking(true);
    try {
      const plainBody = htmlToText(bodyHtml).trim();
      const now = new Date().toISOString();
      const nextEntry: DiaryEntry = {
        id: entry?.id ?? createId(),
        date: dateKey,
        title: title.trim() || "Untitled entry",
        mood,
        bodyHtml: sanitizeHtml(bodyHtml).trim(),
        dailyWin: dailyWin.trim(),
        attachments,
        createdAt: entry?.createdAt ?? now,
        updatedAt: now,
        aiAssessment: aiAssessment || entry?.aiAssessment,
      };
      await onSave(nextEntry);
    } catch (error) {
      setLocalError(getErrorMessage(error));
    } finally {
      setIsWorking(false);
    }
  }

  async function handleDelete() {
    if (!entry) return;
    const confirmed = window.confirm("Delete this diary entry from the GitHub vault file?");
    if (!confirmed) return;
    setLocalError("");
    setIsWorking(true);
    try {
      await onDelete(dateKey);
    } catch (error) {
      setLocalError(getErrorMessage(error));
    } finally {
      setIsWorking(false);
    }
  }

  const handleBack = useCallback(() => {
    if (title.trim() || bodyHtml.trim() || dailyWin.trim() || attachments.length > 0) {
      const draft: DraftEntry = {
        dateKey,
        title,
        mood,
        bodyHtml,
        dailyWin,
        attachments,
        savedAt: new Date().toISOString(),
      };
      saveDraft(draft);
    }
    onBack();
  }, [dateKey, title, mood, bodyHtml, dailyWin, attachments, onBack]);

  return (
    <section className="grid animate-screen-in gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="rounded-[2rem] border border-white/10 bg-slate-950/65 p-4 shadow-2xl shadow-black/40 backdrop-blur-2xl sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <button type="button" onClick={handleBack} className="round-button w-fit">
            Back to calendar
          </button>
          <div className="flex items-center gap-2">
            {entry ? (
              <button type="button" onClick={handleDelete} disabled={isSaving} className="danger-button">
                Delete
              </button>
            ) : null}
            <button type="button" onClick={handleSave} disabled={isSaving} className="nav-button-primary py-3">
              {isSaving ? "Saving..." : "Save entry"}
            </button>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-2 text-xs text-slate-500">
          {hasUnsavedChanges ? (
            <span className="flex items-center gap-1.5 text-amber-400/70">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse" />
              Draft auto-saving...
            </span>
          ) : (
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400/50" />
              Draft saved
            </span>
          )}
        </div>
        <div className="mt-4 rounded-2xl border border-cyan-500/10 bg-gradient-to-r from-cyan-950/20 to-fuchsia-950/20 p-4 relative overflow-hidden group">
          <div className="absolute top-0 right-0 p-3 text-xs text-cyan-400/40 pointer-events-none font-mono">
            ASSISTANT v1.1
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <h4 className="text-sm font-semibold tracking-wide text-cyan-200">Privacy-First AI Writing Assistant</h4>
              <p className="text-xs text-slate-400 mt-0.5">
                Stuck with writer's block? Tap to construct a dynamic, personalized question reflection.
              </p>
            </div>
            <button
              type="button"
              onClick={triggerAIPrompt}
              className="px-3 py-1.5 rounded-xl bg-cyan-400 text-slate-950 font-medium text-xs hover:bg-cyan-300 shadow transition shrink-0"
            >
              Generate Prompt
            </button>
          </div>
          {aiPrompt ? (
            <div className="mt-3 bg-black/40 rounded-xl p-3 border border-white/5 animate-fade-in text-sm text-slate-200 italic leading-relaxed">
              "{aiPrompt}"
            </div>
          ) : null}
        </div>
        <div className="mt-6 space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <MoodChip mood={mood} />
            <span className="rounded-full border border-white/10 bg-white/[0.035] px-4 py-2 text-sm text-slate-400">
              {formatDateLong(dateKey)}
            </span>
            <span
              className={cn(
                "text-xs bg-cyan-500/5 px-3 py-1 rounded-full border border-cyan-500/10",
                isAssessing ? "text-cyan-300/60 animate-pulse" : "text-cyan-300/70",
              )}
            >
              AI Assessment: {isAssessing ? "reading your vibe..." : aiAssessment || " - "}
            </span>
          </div>
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Give today a title"
            className="w-full rounded-3xl border-2 border-cyan-300/25 bg-white/[0.05] px-5 py-4 text-5xl font-bold leading-tight tracking-[-0.04em] text-white outline-none transition-colors placeholder:text-slate-400 focus:border-cyan-300/60 focus:bg-white/[0.08] sm:px-7 sm:py-5 sm:text-7xl"
          />
          <RichTextEditor value={bodyHtml} onChange={setBodyHtml} knownTags={knownTags} />
          {currentTags.length > 0 ? (
            <div className="pt-2">
              <span className="text-xs uppercase tracking-widest text-slate-500 block mb-2">Tags</span>
              <div className="flex flex-wrap gap-1.5">
                {currentTags.map((tag) => (
                  <span
                    key={tag}
                    className="text-xs px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-400/20 text-cyan-200"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-slate-500">
                Tip: type <code className="px-1 py-0.5 rounded bg-white/10">#</code> in your entry to add tags. Press
                space or enter to confirm.
              </p>
            </div>
          ) : (
            <div className="pt-2">
              <p className="text-[11px] text-slate-500">
                Tip: type <code className="px-1 py-0.5 rounded bg-white/10">#tagname</code> in your entry to organize
                it. Press space or enter to confirm.
              </p>
            </div>
          )}
        </div>
        {localError ? <SyncError message={localError} compact /> : null}
      </div>
      <aside className="space-y-4">
        <section className="rounded-[2rem] border border-white/10 bg-white/[0.045] p-5 shadow-2xl shadow-black/30 backdrop-blur-2xl">
          <p className="text-xs uppercase tracking-[0.35em] text-cyan-100/50">Mood</p>
          <p className="mt-3 text-sm leading-6 text-slate-400">
            Pick the color that will light up this day in the calendar and year view.
          </p>
          <div className="mt-5 grid gap-2">
            {MOODS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setMood(item.id)}
                className={cn(
                  "group flex items-center gap-3 rounded-2xl border px-4 py-3 text-left transition duration-300",
                  item.id === mood
                    ? "border-white/30 bg-white/[0.09]"
                    : "border-white/10 bg-black/20 hover:bg-white/[0.055]",
                )}
              >
                <span
                  className="h-4 w-4 rounded-full"
                  style={{ backgroundColor: item.color, boxShadow: `0 0 18px ${item.glow}` }}
                />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-white">{item.label}</span>
                  <span className="block truncate text-xs text-slate-500">{item.description}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
        <section
          className="rounded-[2rem] border border-white/10 bg-white/[0.04] p-5 backdrop-blur-2xl"
          style={{ boxShadow: `0 0 38px ${activeMood.glow}` }}
        >
          <p className="text-xs uppercase tracking-[0.35em] text-cyan-100/50">Daily win</p>
          <textarea
            value={dailyWin}
            onChange={(event) => setDailyWin(event.target.value)}
            placeholder="One small productive thing, lesson, or gain from today..."
            rows={5}
            className="mt-4 min-h-36 w-full resize-none rounded-3xl border border-white/10 bg-black/25 p-4 text-sm leading-6 text-slate-200 outline-none transition placeholder:text-slate-600 focus:border-cyan-200/50 focus:bg-black/35"
          />
        </section>
        <AttachmentPanel attachments={attachments} onChange={setAttachments} onOpenLightbox={onOpenLightbox} />
      </aside>
    </section>
  );
}

/* ==========================================================================
 VIEW ENTRY SCREEN - read-only, no edit / delete affordances
 ========================================================================== */
function ViewEntryScreen({
  dateKey,
  entry,
  assessmentCache,
  onBack,
  onSwitchToEdit,
  onOpenLightbox,
}: {
  dateKey: string;
  entry?: DiaryEntry;
  assessmentCache: Record<string, string>;
  onBack: () => void;
  onSwitchToEdit: () => void;
  onOpenLightbox: (attachments: Attachment[], startIndex: number) => void;
}) {
  if (!entry) {
    return (
      <section className="grid animate-screen-in gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="rounded-[2rem] border border-white/10 bg-slate-950/60 p-6 shadow-2xl shadow-black/40 backdrop-blur-2xl">
          <button type="button" onClick={onBack} className="round-button w-fit">
            Back to calendar
          </button>
          <div className="mt-6 rounded-3xl border border-dashed border-white/15 bg-black/20 p-10 text-center text-slate-400">
            <p className="text-lg">No entry exists for this day.</p>
            <p className="mt-2 text-sm text-slate-500">Use "Write entry" from the calendar to start one.</p>
          </div>
        </div>
      </section>
    );
  }

  const tags = extractManualTags(entry.bodyHtml, entry.title);
  const assessment = assessmentCache[dateKey] || entry.aiAssessment || "";
  const mood = MOOD_BY_ID[entry.mood];
  const totalBytes = totalAttachmentBytes(entry.attachments);

  return (
    <section className="grid animate-screen-in gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="rounded-[2rem] border border-white/10 bg-slate-950/65 p-4 shadow-2xl shadow-black/40 backdrop-blur-2xl sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <button type="button" onClick={onBack} className="round-button w-fit">
            Back to calendar
          </button>
          <div className="flex items-center gap-2">
            <span className="rounded-full border border-white/10 bg-white/[0.035] px-3 py-1.5 text-[10px] uppercase tracking-[0.32em] text-slate-400">
              Read-only view
            </span>
            <button type="button" onClick={onSwitchToEdit} className="nav-button-primary py-3">
              Edit entry
            </button>
          </div>
        </div>
        <div className="mt-6 space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <MoodChip mood={entry.mood} />
            <span className="rounded-full border border-white/10 bg-white/[0.035] px-4 py-2 text-sm text-slate-400">
              {formatDateLong(dateKey)}
            </span>
            {assessment ? (
              <span className="text-xs text-cyan-300/70 bg-cyan-500/5 px-3 py-1 rounded-full border border-cyan-500/10">
                AI Assessment: {assessment}
              </span>
            ) : null}
          </div>
          <h1 className="w-full text-4xl font-semibold tracking-[-0.06em] text-white sm:text-6xl">{entry.title}</h1>

          <div
            className="diary-prose min-h-[18rem] text-base leading-8 text-slate-200"
            dangerouslySetInnerHTML={{ __html: sanitizeHtmlWithTagChips(entry.bodyHtml) }}
          />

          {tags.length > 0 ? (
            <div className="pt-3 border-t border-white/10">
              <span className="text-xs uppercase tracking-widest text-slate-500 block mb-2">Tags</span>
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <span
                    key={tag}
                    className="text-xs px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-400/20 text-cyan-200"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <aside className="space-y-4">
        <section className="rounded-[2rem] border border-white/10 bg-white/[0.045] p-5 shadow-2xl shadow-black/30 backdrop-blur-2xl">
          <p className="text-xs uppercase tracking-[0.35em] text-cyan-100/50">Daily win</p>
          <p className="mt-3 text-sm leading-7 text-slate-300 whitespace-pre-wrap">
            {entry.dailyWin || "No daily win added yet."}
          </p>
        </section>
        <section
          className="rounded-[2rem] border border-white/10 bg-white/[0.04] p-5 backdrop-blur-2xl"
          style={{ boxShadow: `0 0 38px ${mood.glow}` }}
        >
          <p className="text-xs uppercase tracking-[0.35em] text-cyan-100/50">Mood</p>
          <div className="mt-4 flex items-center gap-3">
            <span
              className="h-4 w-4 rounded-full"
              style={{ backgroundColor: mood.color, boxShadow: `0 0 18px ${mood.glow}` }}
            />
            <span className="font-medium text-white">{mood.label}</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">{mood.description}</p>
        </section>
        <section className="rounded-[2rem] border border-white/10 bg-white/[0.045] p-5 shadow-2xl shadow-black/30 backdrop-blur-2xl">
          <p className="text-xs uppercase tracking-[0.35em] text-cyan-100/50">Attachments</p>
          <div className="mt-4 rounded-2xl border border-white/10 bg-black/20 px-4 py-3 text-sm text-slate-400">
            {entry.attachments.length} file{entry.attachments.length === 1 ? "" : "s"} - {formatBytes(totalBytes)}
          </div>
          <div className="mt-4 grid gap-3">
            {entry.attachments.map((attachment, idx) => (
              <div key={attachment.id} className="overflow-hidden rounded-3xl border border-white/10 bg-black/25">
                <button
                  type="button"
                  onClick={() => onOpenLightbox(entry.attachments, idx)}
                  className="block w-full aspect-video bg-slate-900 relative group cursor-zoom-in"
                >
                  {attachment.type.startsWith("image/") ? (
                    <img
                      src={attachment.dataUrl}
                      alt={attachment.name}
                      className="h-full w-full object-cover transition group-hover:opacity-80"
                    />
                  ) : (
                    <video src={attachment.dataUrl} className="h-full w-full object-cover" />
                  )}
                  <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/30 transition opacity-0 group-hover:opacity-100">
                    <span className="bg-black/70 backdrop-blur px-3 py-1.5 rounded-full text-xs text-white font-medium">
                      View fullscreen
                    </span>
                  </span>
                </button>
                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">{attachment.name}</p>
                    <p className="text-xs text-slate-500">{formatBytes(attachment.size)}</p>
                  </div>
                  <a
                    href={attachment.dataUrl}
                    download={attachment.name}
                    className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-300 transition hover:border-cyan-300/40 hover:bg-cyan-400/10 hover:text-cyan-100"
                  >
                    Download
                  </a>
                </div>
              </div>
            ))}
          </div>
        </section>
      </aside>
    </section>
  );
}

/* ==========================================================================
 RICH TEXT EDITOR + #tag dropdown picker
 ========================================================================== */
function RichTextEditor({
  value,
  onChange,
  knownTags,
}: {
  value: string;
  onChange: (value: string) => void;
  knownTags: string[];
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [tagPicker, setTagPicker] = useState<{
    open: boolean;
    query: string;
    top: number;
    left: number;
    startOffset: number;
  }>({ open: false, query: "", top: 0, left: 0, startOffset: 0 });
  const [activeSuggestion, setActiveSuggestion] = useState(0);

  useEffect(() => {
    if (editorRef.current && editorRef.current.innerHTML !== value) {
      editorRef.current.innerHTML = value;
    }
  }, [value]);

  // Build filtered suggestions based on the current query
  const suggestions = useMemo(() => {
    if (!tagPicker.open) return [] as { tag: string; isNew: boolean }[];
    const q = tagPicker.query.toLowerCase();
    const matched = knownTags.filter((t) => t.toLowerCase().startsWith(q));
    const filtered: { tag: string; isNew: boolean }[] = matched.map((tag) => ({ tag, isNew: false }));
    const hasExact = matched.some((m) => m.toLowerCase() === q);
    if (q.length > 0 && !hasExact) {
      filtered.push({ tag: tagPicker.query, isNew: true });
    }
    return filtered.slice(0, 8);
  }, [tagPicker, knownTags]);

  useEffect(() => {
    setActiveSuggestion(0);
  }, [tagPicker.query, tagPicker.open]);

  // Close the picker when clicking outside the editor
  useEffect(() => {
    function handleDocClick(event: MouseEvent) {
      if (!wrapperRef.current) return;
      if (!wrapperRef.current.contains(event.target as Node)) {
        setTagPicker((p) => ({ ...p, open: false }));
      }
    }
    document.addEventListener("mousedown", handleDocClick);
    return () => document.removeEventListener("mousedown", handleDocClick);
  }, []);

  function runCommand(command: string, commandValue?: string) {
    editorRef.current?.focus();
    document.execCommand(command, false, commandValue);
    onChange(editorRef.current?.innerHTML ?? "");
    detectTagTrigger();
  }

  function addLink() {
    const url = window.prompt("Paste the link URL");
    if (!url) return;
    runCommand("createLink", url);
  }

  // Compute the text content of the editor up to the caret position
  function getTextBeforeCaret(): { text: string; node: Node | null; offset: number } {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editorRef.current) return { text: "", node: null, offset: 0 };
    const range = sel.getRangeAt(0);
    const pre = range.cloneRange();
    pre.selectNodeContents(editorRef.current);
    pre.setEnd(range.endContainer, range.endOffset);
    return { text: pre.toString(), node: range.endContainer, offset: range.endOffset };
  }

  // Detect whether the user just typed `#` and is starting a tag token.
  function detectTagTrigger() {
    if (!editorRef.current) return;
    const { text } = getTextBeforeCaret();
    // Match "#" possibly preceded by whitespace/start, followed by optional letters/digits/underscore/hyphen
    const match = text.match(/(^|\s)#([\w-]*)$/);
    if (!match || match.index === undefined) {
      setTagPicker((p) => ({ ...p, open: false }));
      return;
    }
    const query = match[2];
    // Position the dropdown near the caret
    const sel = window.getSelection();
    let rect: DOMRect | null = null;
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0).cloneRange();
      range.collapse(true);
      // Insert a zero-width marker so we can measure its position safely
      const marker = document.createElement("span");
      marker.appendChild(document.createTextNode("\u200B"));
      range.insertNode(marker);
      rect = marker.getBoundingClientRect();
      marker.remove();
    }
    const wrapperRect = wrapperRef.current?.getBoundingClientRect();
    const top = (rect ? rect.bottom : 0) - (wrapperRect?.top ?? 0) + 6;
    const left = (rect ? rect.left : 0) - (wrapperRect?.left ?? 0);
    setTagPicker({
      open: true,
      query,
      top,
      left,
      startOffset: match.index + match[1].length, // index of the '#'
    });
  }

  // Delete the partial `#query` token and replace with the chosen tag
  function applyTag(tagName: string) {
    if (!editorRef.current) return;
    const editor = editorRef.current;
    editor.focus();
    const { text } = getTextBeforeCaret();
    const match = text.match(/(^|\s)#([\w-]*)$/);
    if (!match || match.index === undefined) return;
    const hashIndex = match.index + match[1].length;
    const totalToDelete = match[0].length - match[1].length; // characters including '#'

    // Move caret to end, then delete backwards the required number of chars
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const caretRange = sel.getRangeAt(0);
    // Set selection from (caret - totalToDelete) to caret
    const startRange = document.createRange();
    startRange.setStart(caretRange.endContainer, Math.max(0, caretRange.endOffset - totalToDelete));
    startRange.setEnd(caretRange.endContainer, caretRange.endOffset);
    sel.removeAllRanges();
    sel.addRange(startRange);
    document.execCommand("insertText", false, `#${tagName} `);
    onChange(editor.innerHTML);
    setTagPicker({ open: false, query: "", top: 0, left: 0, startOffset: hashIndex });
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (tagPicker.open && suggestions.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveSuggestion((i) => (i + 1) % suggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveSuggestion((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const pick = suggestions[activeSuggestion];
        if (pick) applyTag(pick.tag);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setTagPicker((p) => ({ ...p, open: false }));
        return;
      }
    }
    // Confirm a new tag when user hits space - commit `#query` if it doesn't match an existing tag exactly
    if (event.key === " " || event.key === "Enter") {
      const { text } = getTextBeforeCaret();
      const match = text.match(/(^|\s)#([\w-]+)$/);
      if (match) {
        const tagName = match[2].toLowerCase();
        // It's already inserted into the text - no special action needed beyond closing the picker.
        setTagPicker((p) => ({ ...p, open: false }));
      }
    }
  }

  return (
    <div ref={wrapperRef} className="relative">
      <div className="overflow-hidden rounded-[1.6rem] border border-white/10 bg-black/25">
        <div className="flex flex-wrap gap-2 border-b border-white/10 bg-white/[0.035] p-3">
          <ToolbarButton label="P" onClick={() => runCommand("formatBlock", "P")} />
          <ToolbarButton label="H1" onClick={() => runCommand("formatBlock", "H1")} />
          <ToolbarButton label="H2" onClick={() => runCommand("formatBlock", "H2")} />
          <ToolbarButton label="B" onClick={() => runCommand("bold")} strong />
          <ToolbarButton label="I" onClick={() => runCommand("italic")} italic />
          <ToolbarButton label="U" onClick={() => runCommand("underline")} underline />
          <ToolbarButton label="List" onClick={() => runCommand("insertUnorderedList")} />
          <ToolbarButton label="Number" onClick={() => runCommand("insertOrderedList")} />
          <ToolbarButton label="Quote" onClick={() => runCommand("formatBlock", "BLOCKQUOTE")} />
          <ToolbarButton label="Link" onClick={addLink} />
          <ToolbarButton label="Clear" onClick={() => runCommand("removeFormat")} />
        </div>
        <div className="relative">
          {!htmlToText(value) && !isFocused ? (
            <div className="pointer-events-none absolute left-5 top-5 text-slate-600">
              Start writing what happened today...
            </div>
          ) : null}
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            onInput={() => {
              onChange(editorRef.current?.innerHTML ?? "");
              detectTagTrigger();
            }}
            onKeyDown={handleKeyDown}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            className="diary-prose min-h-[24rem] px-5 py-5 text-base leading-8 text-slate-200 outline-none sm:min-h-[30rem]"
          />
        </div>
      </div>
      {tagPicker.open && suggestions.length > 0 ? (
        <div
          className="absolute z-30 w-64 max-h-72 overflow-y-auto rounded-2xl border border-cyan-400/30 bg-slate-950/95 shadow-2xl shadow-black/50 backdrop-blur-xl"
          style={{ top: tagPicker.top, left: Math.max(0, tagPicker.left) }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="px-3 py-2 text-[10px] uppercase tracking-[0.25em] text-cyan-300/70 border-b border-white/10">
            {tagPicker.query ? `Tags starting with "#${tagPicker.query}"` : "Existing tags"}
          </div>
          {suggestions.map((s, idx) => (
            <button
              key={`${s.tag}-${idx}`}
              type="button"
              onClick={() => applyTag(s.tag)}
              onMouseEnter={() => setActiveSuggestion(idx)}
              className={cn(
                "flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm transition",
                idx === activeSuggestion ? "bg-cyan-500/15 text-cyan-100" : "text-slate-200 hover:bg-white/[0.06]",
              )}
            >
              <span className="truncate">
                <span className="text-cyan-300/70">#</span>
                {s.tag}
              </span>
              {s.isNew ? (
                <span className="text-[10px] uppercase tracking-widest text-fuchsia-300/80">new</span>
              ) : (
                <span className="text-[10px] text-slate-500">Enter</span>
              )}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ToolbarButton({
  label,
  onClick,
  strong,
  italic,
  underline,
}: {
  label: string;
  onClick: () => void;
  strong?: boolean;
  italic?: boolean;
  underline?: boolean;
}) {
  return (
    <button
      type="button"
      onMouseDown={(event) => {
        event.preventDefault();
        onClick();
      }}
      className={cn(
        "rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-cyan-200/40 hover:bg-cyan-200/10 hover:text-white",
        strong ? "font-black" : "",
        italic ? "italic" : "",
        underline ? "underline" : "",
      )}
    >
      {label}
    </button>
  );
}

/* ==========================================================================
 ATTACHMENT PANEL
 ========================================================================== */
function AttachmentPanel({
  attachments,
  onChange,
  onOpenLightbox,
}: {
  attachments: Attachment[];
  onChange: (attachments: Attachment[]) => void;
  onOpenLightbox: (attachments: Attachment[], startIndex: number) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState("");
  const totalBytes = totalAttachmentBytes(attachments);

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const files = event.target.files;
    if (!files?.length) return;
    setError("");
    const oversizedFiles: string[] = [];
    Array.from(files).forEach((file) => {
      if (file.size > MAX_FILE_SIZE_BYTES) {
        oversizedFiles.push(`${file.name} (${formatBytes(file.size)})`);
      }
    });
    if (oversizedFiles.length > 0) {
      setError(`These files exceed the 500MB limit: ${oversizedFiles.join(", ")}`);
      event.target.value = "";
      return;
    }
    setIsLoading(true);
    setLoadingProgress("Preparing to load files...");
    try {
      const nextAttachments = await filesToAttachments(files, (progress) => setLoadingProgress(progress));
      onChange([...attachments, ...nextAttachments]);
    } catch (readError) {
      setError(getErrorMessage(readError));
    } finally {
      setIsLoading(false);
      setLoadingProgress("");
      event.target.value = "";
    }
  }

  return (
    <section className="rounded-[2rem] border border-white/10 bg-white/[0.045] p-5 shadow-2xl shadow-black/30 backdrop-blur-2xl">
      <input
        ref={inputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        className="hidden"
        onChange={handleFileChange}
      />
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.35em] text-cyan-100/50">Attachments</p>
          <p className="mt-3 text-sm leading-6 text-slate-400">
            Attach photos or videos. Click media to view fullscreen. For reliable GitHub saves, keep total under ~75MB
            (base64 adds overhead).
          </p>
        </div>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={isLoading}
          className="round-button shrink-0"
        >
          {isLoading ? "Loading..." : "Add"}
        </button>
      </div>
      {loadingProgress ? (
        <div className="mt-3 rounded-2xl border border-cyan-500/20 bg-cyan-500/10 px-4 py-3 text-sm text-cyan-200/80 animate-pulse">
          {loadingProgress}
        </div>
      ) : null}
      <div className="mt-4 rounded-2xl border border-white/10 bg-black/20 px-4 py-3 text-sm text-slate-400">
        {attachments.length} file{attachments.length === 1 ? "" : "s"} / {formatBytes(totalBytes)}
      </div>
      {totalBytes > 50 * 1024 * 1024 ? (
        <p className="mt-3 rounded-2xl border border-amber-300/20 bg-amber-300/10 px-4 py-3 text-sm leading-6 text-amber-100/80">
          GitHub API has a ~100MB limit per file after base64 encoding. Files over ~75MB raw (or 500MB total) may fail
          to save.
          {totalBytes > 75 * 1024 * 1024 ? (
            <strong className="block mt-1 text-rose-300">
              Current attachments total {formatBytes(totalBytes)} which may cause GitHub save errors (HTTP 500).
              Consider removing larger videos.
            </strong>
          ) : null}
        </p>
      ) : null}
      {error ? <SyncError message={error} compact /> : null}
      <div className="mt-4 grid gap-3">
        {attachments.map((attachment, idx) => (
          <div key={attachment.id} className="overflow-hidden rounded-3xl border border-white/10 bg-black/25">
            <button
              type="button"
              onClick={() => onOpenLightbox(attachments, idx)}
              className="block w-full aspect-video bg-slate-900 relative group cursor-zoom-in"
            >
              {attachment.type.startsWith("image/") ? (
                <img
                  src={attachment.dataUrl}
                  alt={attachment.name}
                  className="h-full w-full object-cover transition group-hover:opacity-80"
                />
              ) : (
                <video src={attachment.dataUrl} className="h-full w-full object-cover" />
              )}
              <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/30 transition opacity-0 group-hover:opacity-100">
                <span className="bg-black/70 backdrop-blur px-3 py-1.5 rounded-full text-xs text-white font-medium">
                  Click to view fullscreen
                </span>
              </span>
            </button>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">{attachment.name}</p>
                <p className="text-xs text-slate-500">{formatBytes(attachment.size)}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={attachment.dataUrl}
                  download={attachment.name}
                  className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-300 transition hover:border-cyan-300/40 hover:bg-cyan-400/10 hover:text-cyan-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  Download
                </a>
                <button
                  type="button"
                  onClick={() => onChange(attachments.filter((item) => item.id !== attachment.id))}
                  className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-300 transition hover:border-rose-300/40 hover:bg-rose-400/10 hover:text-rose-100"
                >
                  Remove
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ==========================================================================
 YEAR PIXELS VIEW
 ========================================================================== */
function YearPixelsView({
  year,
  entryByDate,
  onYearChange,
  onBack,
  onOpenEntry,
}: {
  year: number;
  entryByDate: Map<string, DiaryEntry>;
  onYearChange: (year: number) => void;
  onBack: () => void;
  onOpenEntry: (dateKey: string) => void;
}) {
  const months = useMemo(() => Array.from({ length: 12 }, (_, monthIndex) => new Date(year, monthIndex, 1)), [year]);
  const writtenDays = [...entryByDate.values()].filter((entry) => keyToDate(entry.date).getFullYear() === year).length;
  return (
    <section className="animate-screen-in space-y-5">
      <div className="rounded-[2rem] border border-white/10 bg-slate-950/65 p-5 shadow-2xl shadow-black/40 backdrop-blur-2xl sm:p-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-3">
            <p className="text-sm uppercase tracking-[0.5em] text-fuchsia-200/50">Year in pixels</p>
            <h1 className="text-6xl font-semibold tracking-[-0.08em] text-white sm:text-8xl">{year}</h1>
            <p className="max-w-2xl text-sm leading-6 text-slate-400">
              Every dot is a day. Saved entries glow with the mood you chose, so the year becomes a private emotional
              map.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={onBack} className="round-button">
              Back
            </button>
            <button type="button" onClick={() => onYearChange(year - 1)} className="round-button">
              Prev year
            </button>
            <button type="button" onClick={() => onYearChange(new Date().getFullYear())} className="round-button">
              This year
            </button>
            <button type="button" onClick={() => onYearChange(year + 1)} className="round-button">
              Next year
            </button>
          </div>
        </div>
        <div className="mt-6 flex flex-wrap items-center gap-3 text-sm text-slate-400">
          <span className="rounded-full border border-white/10 bg-white/[0.035] px-4 py-2">
            {writtenDays} written day{writtenDays === 1 ? "" : "s"}
          </span>
          <span className="rounded-full border border-white/10 bg-white/[0.035] px-4 py-2">
            Click any pixel to open that date
          </span>
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {months.map((monthDate) => (
          <MonthPixelPanel
            key={monthDate.toISOString()}
            monthDate={monthDate}
            entryByDate={entryByDate}
            onOpenEntry={onOpenEntry}
          />
        ))}
      </div>
      <MoodLegend />
    </section>
  );
}

function MonthPixelPanel({
  monthDate,
  entryByDate,
  onOpenEntry,
}: {
  monthDate: Date;
  entryByDate: Map<string, DiaryEntry>;
  onOpenEntry: (dateKey: string) => void;
}) {
  const monthName = MONTH_NAMES[monthDate.getMonth()];
  const cells = buildMonthCells(monthDate);
  return (
    <section className="rounded-[1.7rem] border border-white/10 bg-white/[0.035] p-4 backdrop-blur-2xl transition duration-300 hover:bg-white/[0.055]">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-white">{monthName}</h2>
        <span className="text-xs text-slate-500">{monthDate.getFullYear()}</span>
      </div>
      <div className="grid grid-cols-7 gap-2">
        {cells.map((cell) => {
          const entry = entryByDate.get(cell.dateKey);
          const mood = entry ? MOOD_BY_ID[entry.mood] : null;
          return (
            <button
              key={cell.dateKey}
              type="button"
              onClick={() => onOpenEntry(cell.dateKey)}
              title={`${formatDateLong(cell.dateKey)}${entry ? ` - ${entry.title}` : ""}`}
              className={cn(
                "aspect-square rounded-full transition duration-300 hover:scale-150 hover:ring-2 hover:ring-cyan-100/60",
                cell.inCurrentMonth ? "opacity-100" : "opacity-20",
              )}
              style={{
                backgroundColor: mood?.color ?? "rgba(148, 163, 184, 0.2)",
                boxShadow: mood ? `0 0 16px ${mood.glow}` : "none",
              }}
            />
          );
        })}
      </div>
    </section>
  );
}

/* ==========================================================================
 AI INTELLIGENCE VIEW - manual tag filter, no Automatic Topic Cloud
 ========================================================================== */
function AIIntelligenceView({
  entries,
  entryByDate,
  onJumpToEntry,
  indexingState,
  onRetryIndexing,
}: {
  entries: DiaryEntry[];
  entryByDate: Map<string, DiaryEntry>;
  onJumpToEntry: (dateKey: string) => void;
  indexingState: SearchIndexingState;
  onRetryIndexing: () => void;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [aiAnswer, setAiAnswer] = useState("");
  const [isSearchingAI, setIsSearchingAI] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const lastSearchAtRef = useRef(0);
  const SEARCH_DEBOUNCE_MS = 1000;

  // Manual tag cloud - aggregated from #tags across all entries
  const globalTagCloud = useMemo(() => {
    const map: Record<string, number> = {};
    entries.forEach((e) => {
      extractManualTags(e.bodyHtml, e.title).forEach((tag) => {
        map[tag] = (map[tag] || 0) + 1;
      });
    });
    return Object.entries(map)
      .map(([text, count]) => ({ text, count }))
      .sort((a, b) => b.count - a.count);
  }, [entries]);

  const expandedTerms = useMemo(() => {
    const queries = searchQuery.toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (queries.length === 0) return [];
    const terms = [...queries];
    queries.forEach((q) => {
      if (SEMANTIC_DICTIONARY[q]) terms.push(...SEMANTIC_DICTIONARY[q]);
      Object.entries(SEMANTIC_DICTIONARY).forEach(([key, synonyms]) => {
        if (synonyms.includes(q) && !terms.includes(key)) terms.push(key);
      });
    });
    return Array.from(new Set(terms));
  }, [searchQuery]);

  const filteredEntries = useMemo(() => {
    return entries
      .filter((item) => {
        const bodyClean = htmlToText(item.bodyHtml).toLowerCase();
        const titleClean = item.title.toLowerCase();
        const dateString = item.date;
        if (activeTag) {
          const itemTags = extractManualTags(item.bodyHtml, item.title);
          if (!itemTags.includes(activeTag)) return false;
        }
        if (expandedTerms.length > 0) {
          return expandedTerms.some(
            (term) => bodyClean.includes(term) || titleClean.includes(term) || dateString.includes(term),
          );
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [entries, expandedTerms, activeTag]);

  const emotionalDistribution = useMemo(() => {
    const tallies: Record<MoodId, number> = {
      happy: 0,
      depressed: 0,
      sleepy: 0,
      angry: 0,
      romantic: 0,
      crazy: 0,
      meh: 0,
    };
    entries.forEach((e) => {
      if (tallies[e.mood] !== undefined) tallies[e.mood]++;
    });
    return tallies;
  }, [entries]);

  const maxDistributionCount = Math.max(...Object.values(emotionalDistribution), 1);

  async function handleAISubmit(e: FormEvent) {
    e.preventDefault();
    if (!searchQuery.trim()) return;

    // Debounce: ignore rapid resubmits within 1s
    const now = Date.now();
    if (now - lastSearchAtRef.current < SEARCH_DEBOUNCE_MS) {
      setAiAnswer("Please wait a moment before searching again...");
      return;
    }
    lastSearchAtRef.current = now;

    if (isSearchingAI) return; // lock - prevents queue collision
    setIsSearchingAI(true);
    setSearchError(null);
    setAiAnswer("Thinking through your timeline memory...");

    try {
      const response = await smartAISearch(searchQuery, entries);
      if (!response || response.trim().length === 0) {
        setAiAnswer("I couldn't pull up a clear answer for that query. Try rephrasing with a keyword or a date hint.");
        setSearchError("Empty response from the AI.");
      } else {
        setAiAnswer(response);
      }
    } catch (err) {
      setAiAnswer("AI is busy or temporarily unavailable. Please wait a few seconds and try again.");
      setSearchError(getErrorMessage(err));
    } finally {
      setIsSearchingAI(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_360px] animate-screen-in">
      <div className="min-w-0 rounded-[2rem] border border-white/10 bg-slate-950/60 p-4 shadow-2xl shadow-black/40 backdrop-blur-2xl sm:p-6 space-y-6">
        <div className="space-y-2">
          <p className="text-sm uppercase tracking-[0.5em] text-cyan-200/50">Semantic Intelligence</p>
          <h1 className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            Vault Search & Deep Analytics
          </h1>
          <p className="text-sm text-slate-400 max-w-2xl">
            Type natural questions or timeline queries. Hit the <strong className="text-cyan-200">Ask AI Brain</strong>{" "}
            button to prompt Llama to traverse dates and language gaps natively. Dates in AI responses are clickable!
          </p>
        </div>

        {indexingState.total > 0 ? (
          <div
            className={cn(
              "rounded-2xl border p-4 transition",
              indexingState.failed > 0
                ? "border-amber-400/30 bg-amber-500/10"
                : indexingState.isIndexing || indexingState.pending > 0
                  ? "border-cyan-400/25 bg-cyan-500/10"
                  : "border-emerald-400/25 bg-emerald-500/10",
            )}
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={cn(
                    "h-3 w-3 rounded-full shrink-0",
                    indexingState.failed > 0
                      ? "bg-amber-400 shadow-[0_0_18px_rgba(251,191,36,0.65)]"
                      : indexingState.isIndexing || indexingState.pending > 0
                        ? "bg-cyan-300 shadow-[0_0_18px_rgba(103,232,249,0.55)] animate-pulse"
                        : "bg-emerald-400 shadow-[0_0_18px_rgba(52,211,153,0.55)]",
                  )}
                />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-white">
                    Memory index: {indexingState.indexed}/{indexingState.total} indexed
                  </p>
                  <p className="text-xs text-slate-400">{indexingState.message}</p>
                </div>
              </div>
              {indexingState.failed > 0 ? (
                <button
                  type="button"
                  onClick={onRetryIndexing}
                  disabled={indexingState.isIndexing}
                  className="round-button w-fit border-amber-300/30 bg-amber-400/10 text-amber-100 hover:border-amber-200/50"
                >
                  Retry failed
                </button>
              ) : null}
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full border border-white/10 bg-black/40">
              <div
                className={cn(
                  "h-full rounded-full transition-all duration-500",
                  indexingState.failed > 0 ? "bg-amber-400" : "bg-cyan-300",
                )}
                style={{
                  width: `${indexingState.total > 0 ? Math.round((indexingState.indexed / indexingState.total) * 100) : 100}%`,
                }}
              />
            </div>
          </div>
        ) : null}

        <form
          onSubmit={handleAISubmit}
          className="relative rounded-2xl border border-white/10 bg-black/40 px-4 py-3 flex items-center gap-3 shadow-inner focus-within:border-cyan-400/50 transition"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="text-slate-400 shrink-0"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder='Try asking "When did I go to the beach?" or "entries mentioning Alex"...'
            className="min-w-0 w-full bg-transparent outline-none border-none text-slate-100 placeholder:text-slate-600 text-base pr-2"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setAiAnswer("");
                setSearchError(null);
              }}
              className="text-xs text-slate-500 hover:text-white px-1"
            >
              Clear
            </button>
          ) : null}
          <button
            type="submit"
            disabled={isSearchingAI || !searchQuery.trim()}
            className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-cyan-500 to-fuchsia-600 text-white font-medium text-xs hover:opacity-90 transition shrink-0 disabled:opacity-40"
          >
            {isSearchingAI ? "Thinking..." : "Ask AI Brain"}
          </button>
        </form>
        {expandedTerms.length > 0 ? (
          <div className="flex flex-wrap gap-2 items-center text-xs text-slate-400 bg-white/[0.02] p-2.5 rounded-xl border border-white/5">
            <span className="text-cyan-400/70 font-mono">Concept expansion matches:</span>
            {expandedTerms.map((t) => (
              <span key={t} className="px-2 py-0.5 rounded bg-cyan-950/40 border border-cyan-800/30 text-cyan-300">
                {t}
              </span>
            ))}
          </div>
        ) : null}
        {activeTag ? (
          <div className="flex items-center justify-between bg-fuchsia-950/20 border border-fuchsia-500/20 px-4 py-2 rounded-xl text-sm text-fuchsia-200">
            <span>
              Filtering workspace to only entries matching topic: <strong>#{activeTag}</strong>
            </span>
            <button
              type="button"
              onClick={() => setActiveTag(null)}
              className="text-xs uppercase tracking-wider underline hover:text-white"
            >
              Remove Filter
            </button>
          </div>
        ) : null}
        {aiAnswer ? (
          <div className="p-5 rounded-2xl border border-fuchsia-500/20 bg-gradient-to-br from-cyan-950/30 to-fuchsia-950/30 shadow-xl backdrop-blur-xl animate-fade-in">
            <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-400 mb-2 flex items-center gap-2">
              <span>AI Cognitive Brain Conclusion</span>
              <span className="text-cyan-400/50 text-[10px]">(Click any date to jump to that entry)</span>
            </h4>
            <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-wrap font-sans">
              <AIResponseRenderer
                text={aiAnswer}
                onDateClick={onJumpToEntry}
                allowedDates={new Set(entries.map((e) => e.date))}
              />
            </p>
            {searchError ? (
              <p className="mt-3 text-[10px] uppercase tracking-widest text-amber-300/80">{searchError}</p>
            ) : null}
          </div>
        ) : null}
        <div className="space-y-3">
          <div className="flex items-center justify-between border-b border-white/5 pb-2">
            <h3 className="text-xs uppercase tracking-[0.2em] text-slate-400 font-semibold">
              Matched Entries Output ({filteredEntries.length})
            </h3>
            <span className="text-xs text-slate-600">Click entry row to jump instantly to document layout editor</span>
          </div>
          {filteredEntries.length > 0 ? (
            <div className="space-y-2.5 max-h-[32rem] overflow-y-auto pr-1">
              {filteredEntries.map((item) => {
                const option = MOOD_BY_ID[item.mood];
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onJumpToEntry(item.date)}
                    className="w-full text-left flex items-center justify-between gap-4 p-4 rounded-2xl border border-white/10 bg-white/[0.02] hover:bg-white/[0.06] hover:border-cyan-400/30 transition duration-200 group"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono tracking-wider text-cyan-300/80 bg-cyan-950/40 border border-cyan-900/50 px-2 py-0.5 rounded">
                          {item.date}
                        </span>
                        <h4 className="font-medium text-white truncate group-hover:text-cyan-200 transition">
                          {item.title}
                        </h4>
                      </div>
                      <p className="text-xs text-slate-400 truncate max-w-xl">{htmlToText(item.bodyHtml)}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-slate-500 hidden sm:inline">{item.aiAssessment || ""}</span>
                      <span
                        className="h-3 w-3 rounded-full"
                        style={{ backgroundColor: option?.color, boxShadow: `0 0 12px ${option?.glow}` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-white/10 p-10 text-center text-slate-500 text-sm">
              No entries found matching the given parameters. Try revising your text query strings or toggle active
              filter tags.
            </div>
          )}
        </div>
      </div>
      <aside className="min-w-0 space-y-4 animate-float-in">
        <section className="rounded-[2rem] border border-white/10 bg-white/[0.045] p-5 shadow-2xl shadow-black/30 backdrop-blur-2xl space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs uppercase tracking-[0.35em] text-cyan-100/50">Mood Graph (Pie)</p>
            <span className="text-[10px] text-slate-500">{entries.length} entries</span>
          </div>
          <div className="pt-2 flex items-start gap-4">
            <MoodPieChart moods={MOODS} distribution={emotionalDistribution} />
            <div className="flex-1 space-y-2">
              {MOODS.map((m) => {
                const count = emotionalDistribution[m.id] || 0;
                const pct = entries.length ? (count / entries.length) * 100 : 0;
                return (
                  <div key={m.id} className="flex items-center justify-between text-xs">
                    <span className="text-white font-medium flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: m.color, boxShadow: `0 0 12px ${m.glow}` }}
                      />
                      {m.label}
                    </span>
                    <span className="text-slate-500">
                      {count} ({pct.toFixed(0)}%)
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
        <section className="rounded-[2rem] border border-white/10 bg-white/[0.035] p-5 backdrop-blur-2xl space-y-4">
          <div>
            <p className="text-xs uppercase tracking-[0.35em] text-fuchsia-200/50">Your Tag Cloud</p>
            <p className="text-xs text-slate-400 mt-1">
              Tags you added with <code className="px-1 py-0.5 rounded bg-white/10">#</code> in your entries. Click a
              tag to filter results to entries that contain it.
            </p>
          </div>
          {globalTagCloud.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pt-2">
              {globalTagCloud.map((tag) => (
                <button
                  key={tag.text}
                  type="button"
                  onClick={() => setActiveTag(activeTag === tag.text ? null : tag.text)}
                  className={cn(
                    "text-xs px-2.5 py-1 rounded-xl border transition duration-150",
                    activeTag === tag.text
                      ? "bg-fuchsia-500/20 border-fuchsia-400 text-fuchsia-200 shadow"
                      : "bg-black/30 border-white/10 text-slate-300 hover:border-cyan-400/40 hover:bg-white/5",
                  )}
                >
                  #{tag.text} <span className="text-[10px] opacity-40 ml-0.5">({tag.count})</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-500 italic">
              No tags yet. Add <code className="px-1 py-0.5 rounded bg-white/10">#yourtag</code> in any entry and
              they'll appear here.
            </p>
          )}
        </section>
        <MoodLegend />
      </aside>
    </div>
  );
}

/* ==========================================================================
 MONTH + YEAR SCROLL-WHEEL PICKER MODAL

 Smooth fade-in backdrop, two iOS-style scrollable wheels (month + year),
 snap-to-center selection, with Prev / Today / Next preserved on the
 HomeView behind it. Date selection still happens via the calendar grid.
 ========================================================================== */
function MonthYearPicker({
  month,
  year,
  onConfirm,
  onCancel,
}: {
  month: number; // 0..11
  year: number;
  onConfirm: (month: number, year: number) => void;
  onCancel: () => void;
}) {
  const [tempMonth, setTempMonth] = useState(month);
  const [tempYear, setTempYear] = useState(year);

  const currentYear = new Date().getFullYear();
  const yearOptions = useMemo(() => {
    const start = Math.min(1990, year) - 5;
    const end = Math.max(currentYear + 50, year) + 5;
    const out: number[] = [];
    for (let y = start; y <= end; y++) out.push(y);
    return out;
  }, [year, currentYear]);

  // Close on Esc
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onCancel();
      if (e.key === "Enter") onConfirm(tempMonth, tempYear);
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onCancel, onConfirm, tempMonth, tempYear]);

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 backdrop-blur-md animate-fade-in"
      onClick={onCancel}
    >
      <div
        className="relative w-[min(92vw,30rem)] rounded-[2rem] border border-white/10 bg-slate-950/95 p-6 shadow-2xl shadow-black/60 backdrop-blur-2xl animate-float-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.4em] text-cyan-200/60">Jump to</p>
            <h2 className="mt-1 text-2xl font-semibold text-white">Pick month & year</h2>
          </div>
          <button type="button" onClick={onCancel} className="round-button !px-3 !py-2" aria-label="Close picker">
            X
          </button>
        </div>
        <div className="mt-6 flex gap-4 justify-center">
          <ScrollWheel label="Month" items={MONTH_NAMES} valueIndex={tempMonth} onChange={(idx) => setTempMonth(idx)} />
          <ScrollWheel
            label="Year"
            items={yearOptions.map((y) => String(y))}
            valueIndex={yearOptions.indexOf(tempYear)}
            onChange={(idx) => setTempYear(yearOptions[idx])}
          />
        </div>
        <div className="mt-6 flex items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            Tap a value to jump, scroll for more. Calendar grid below picks the day.
          </p>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onCancel} className="nav-button px-4 py-2.5">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onConfirm(tempMonth, tempYear)}
              className="nav-button-primary px-5 py-2.5"
            >
              Go to {MONTH_SHORT[tempMonth]} {tempYear}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

const SCROLL_WHEEL_ITEM_HEIGHT = 44;
const SCROLL_WHEEL_VISIBLE = 5;

function ScrollWheel({
  label,
  items,
  valueIndex,
  onChange,
}: {
  label: string;
  items: string[];
  valueIndex: number;
  onChange: (index: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const programmaticScrollRef = useRef(false);
  const lastReportedIndexRef = useRef<number>(valueIndex);

  // Initial & programmatic scroll to the currently selected value
  useEffect(() => {
    if (!containerRef.current) return;
    const target = Math.max(0, valueIndex) * SCROLL_WHEEL_ITEM_HEIGHT;
    if (Math.abs(containerRef.current.scrollTop - target) > 1) {
      programmaticScrollRef.current = true;
      containerRef.current.scrollTo({ top: target, behavior: "smooth" });
      window.setTimeout(() => {
        programmaticScrollRef.current = false;
      }, 400);
    }
  }, [valueIndex]);

  // Snap-to-center detection while user scrolls
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    function handleScroll() {
      if (!container) return;
      if (programmaticScrollRef.current) return;
      const raw = container.scrollTop / SCROLL_WHEEL_ITEM_HEIGHT;
      const snapped = Math.round(raw);
      if (snapped !== lastReportedIndexRef.current && snapped >= 0 && snapped < items.length) {
        lastReportedIndexRef.current = snapped;
        onChange(snapped);
      }
    }
    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => container.removeEventListener("scroll", handleScroll);
  }, [items.length, onChange]);

  // Pad with empty items so the centered value is visually in the middle
  const padCount = Math.floor(SCROLL_WHEEL_VISIBLE / 2);
  const paddedItems = [...Array(padCount).fill(""), ...items, ...Array(padCount).fill("")];

  return (
    <div className="flex-1 min-w-0">
      <p className="text-center text-[10px] uppercase tracking-[0.3em] text-cyan-200/60 mb-2">{label}</p>
      <div
        className="relative overflow-hidden rounded-2xl border border-white/10 bg-black/40"
        style={{ height: SCROLL_WHEEL_ITEM_HEIGHT * SCROLL_WHEEL_VISIBLE }}
      >
        {/* Top + bottom fade overlays */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-slate-950 to-transparent z-10" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-slate-950 to-transparent z-10" />
        {/* Highlighted selection band */}
        <div
          className="pointer-events-none absolute inset-x-2 z-0 rounded-xl border border-fuchsia-400/30 bg-fuchsia-500/10 shadow-[0_0_25px_rgba(217,70,239,0.25)]"
          style={{
            top: SCROLL_WHEEL_ITEM_HEIGHT * padCount,
            height: SCROLL_WHEEL_ITEM_HEIGHT,
          }}
        />
        <div
          ref={containerRef}
          className="relative z-[5] h-full overflow-y-auto px-2 py-0 scroll-smooth [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          style={{ scrollSnapType: "y mandatory" }}
        >
          {paddedItems.map((item, idx) => {
            const realIndex = idx - padCount;
            const isSelected = realIndex === valueIndex;
            const isPlaceholder = item === "";
            return (
              <button
                key={`${item}-${idx}`}
                type="button"
                disabled={isPlaceholder}
                onClick={() => {
                  if (isPlaceholder) return;
                  onChange(realIndex);
                }}
                className={cn(
                  "block w-full text-center transition-all duration-200 snap-center",
                  isPlaceholder ? "cursor-default" : "cursor-pointer",
                  isSelected
                    ? "text-white text-lg font-semibold"
                    : isPlaceholder
                      ? ""
                      : "text-slate-400 text-base hover:text-slate-200",
                )}
                style={{ height: SCROLL_WHEEL_ITEM_HEIGHT, lineHeight: `${SCROLL_WHEEL_ITEM_HEIGHT}px` }}
              >
                {isPlaceholder ? "\u00A0" : item}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
 MOOD PIE CHART + LEGEND
 ========================================================================== */
function MoodPieChart({ moods, distribution }: { moods: MoodOption[]; distribution: Record<MoodId, number> }) {
  const total = moods.reduce((sum, m) => sum + (distribution[m.id] || 0), 0);
  const normalized = total || 1;
  let cumulative = 0;
  const radius = 44;
  const stroke = 12;
  return (
    <div className="relative flex-shrink-0">
      <div className="relative">
        <svg width={120} height={120} viewBox="0 0 120 120" className="drop-shadow">
          <circle cx="60" cy="60" r={radius} stroke="rgba(255,255,255,0.08)" strokeWidth={stroke} fill="none" />
          {moods.map((m) => {
            const value = distribution[m.id] || 0;
            if (value === 0) return null; // no entries -> no dot
            const fraction = value / normalized;
            const dash = 2 * Math.PI * radius;
            const seg = dash * fraction;
            const offset = dash * (1 - cumulative);
            cumulative += fraction;
            return (
              <circle
                key={m.id}
                cx="60"
                cy="60"
                r={radius}
                stroke={m.color}
                strokeWidth={stroke}
                strokeLinecap="butt" // no round cap = no ghost dot
                fill="none"
                strokeDasharray={`${seg} ${dash - seg}`}
                strokeDashoffset={offset}
                transform="rotate(-90 60 60)"
                style={{ filter: `drop-shadow(0 0 10px ${m.glow})` }}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex items-center justify-center flex-col text-center">
          <div className="text-[10px] uppercase tracking-widest text-cyan-100/50">mood mix</div>
          <div className="text-lg font-semibold text-white">{total}</div>
          <div className="text-[10px] text-slate-400">entries</div>
        </div>
      </div>
    </div>
  );
}

function MoodLegend() {
  return (
    <section className="rounded-[2rem] border border-white/10 bg-white/[0.035] p-5 backdrop-blur-2xl">
      <p className="text-xs uppercase tracking-[0.35em] text-cyan-100/50">Mood colors</p>
      <div className="mt-4 grid gap-3">
        {MOODS.map((mood) => (
          <div key={mood.id} className="flex items-center gap-3 text-sm text-slate-300">
            <span
              className="h-3 w-3 rounded-full"
              style={{ backgroundColor: mood.color, boxShadow: `0 0 16px ${mood.glow}` }}
            />
            <span className="font-medium text-white">{mood.label}</span>
            <span className="text-slate-500">{mood.description}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function MoodChip({ mood }: { mood: MoodId }) {
  const option = MOOD_BY_ID[mood];
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-black/20 px-4 py-2 text-sm text-slate-200">
      <span
        className="h-2.5 w-2.5 rounded-full"
        style={{ backgroundColor: option.color, boxShadow: `0 0 16px ${option.glow}` }}
      />
      {option.label}
    </span>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-2">
      <span className="text-xs font-medium uppercase tracking-[0.24em] text-slate-500">{label}</span>
      {children}
    </label>
  );
}

function SyncError({ message, compact }: { message: string; compact?: boolean }) {
  return (
    <div
      className={cn(
        "rounded-2xl border border-rose-300/20 bg-rose-500/10 text-sm leading-6 text-rose-100 shadow-2xl shadow-rose-950/20 backdrop-blur-xl",
        compact ? "mt-4 px-4 py-3" : "mb-5 px-5 py-4",
      )}
    >
      {message}
    </div>
  );
}

function AmbientBackdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="aurora-orb aurora-orb-a" />
      <div className="aurora-orb aurora-orb-b" />
      <div className="aurora-orb aurora-orb-c" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(255,255,255,0.08),transparent_32%),linear-gradient(180deg,rgba(2,3,10,0)_0%,rgba(2,3,10,0.72)_78%,#02030a_100%)]" />
      <div className="absolute inset-0 opacity-[0.12] [background-image:linear-gradient(rgba(255,255,255,0.08)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.08)_1px,transparent_1px)] [background-size:72px_72px]" />
    </div>
  );
}

/* ==========================================================================
 DRAFT + ASSESSMENT CACHE HELPERS
 ========================================================================== */
function saveDraft(draft: DraftEntry): void {
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch (e) {
    console.warn("Failed to save draft to localStorage:", e);
  }
}

function loadDraft(dateKey: string): DraftEntry | null {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const draft = JSON.parse(raw) as DraftEntry;
    return draft.dateKey === dateKey ? draft : null;
  } catch {
    return null;
  }
}

function clearDraft(dateKey: string): void {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (raw) {
      const draft = JSON.parse(raw) as DraftEntry;
      if (draft.dateKey === dateKey) {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
      }
    }
  } catch {
    /* ignore */
  }
}

function loadAssessmentCache(): Record<string, string> {
  try {
    const raw = localStorage.getItem(ASSESSMENT_CACHE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

function saveAssessmentCache(cache: Record<string, string>) {
  try {
    localStorage.setItem(ASSESSMENT_CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* ignore */
  }
}

function createEmptyVault(): VaultData {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries: [],
  };
}

function loadStoredConfig(): GitHubConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return null;
    return { ...DEFAULT_CONFIG, ...(JSON.parse(raw) as Partial<GitHubConfig>) };
  } catch {
    return null;
  }
}

function normalizeConfig(config: GitHubConfig): GitHubConfig {
  return {
    owner: config.owner.trim(),
    repo: config.repo.trim(),
    branch: config.branch.trim() || "main",
    path: config.path.trim().replace(/^\/+/, "") || DEFAULT_CONFIG.path,
    token: config.token.trim(),
  };
}

/* ==========================================================================
 GOOGLE DRIVE BACKUP HELPERS
 ========================================================================== */
function stripHtmlToText(html: string): string {
  const withBreaks = html.replace(/<\/(p|div|li|h[1-6])>/gi, "\n").replace(/<br\s*\/?>/gi, "\n");
  const withoutTags = withBreaks.replace(/<[^>]+>/g, "");
  const decoded = withoutTags
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"');
  return decoded
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildDriveBackupText(vault: VaultData): string {
  const lines: string[] = [];
  lines.push("MOONLIT DIARY - FULL BACKUP");
  lines.push(`Exported ${new Date().toLocaleString()}`);
  lines.push(`${vault.entries.length} ${vault.entries.length === 1 ? "entry" : "entries"}`);
  lines.push("=".repeat(60));
  const sorted = [...vault.entries].sort((a, b) => a.date.localeCompare(b.date));
  for (const entry of sorted) {
    lines.push("");
    lines.push(`Date: ${entry.date}`);
    lines.push(`Title: ${entry.title || "(untitled)"}`);
    lines.push(`Mood: ${entry.mood}`);
    if (entry.dailyWin) lines.push(`Daily win: ${entry.dailyWin}`);
    if (entry.attachments?.length) {
      lines.push(`Attachments: ${entry.attachments.length} photo(s) - not included in this text backup, view in app`);
    }
    lines.push("-".repeat(40));
    lines.push(stripHtmlToText(entry.bodyHtml) || "(no written content)");
    lines.push("=".repeat(60));
  }
  return lines.join("\n");
}

async function findExistingDriveFileId(token: string): Promise<string | null> {
  const cached = localStorage.getItem(DRIVE_FILE_ID_STORAGE_KEY);
  if (cached) return cached;
  const query = encodeURIComponent(`name='${DRIVE_BACKUP_FILE_NAME}' and trashed=false`);
  const res = await fetch(`https://www.googleapis.com/drive/v3/files?q=${query}&spaces=drive&fields=files(id,name)`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Drive search failed: ${res.status}`);
  const data = (await res.json()) as { files?: { id: string }[] };
  const fileId = data.files?.[0]?.id ?? null;
  if (fileId) localStorage.setItem(DRIVE_FILE_ID_STORAGE_KEY, fileId);
  return fileId;
}

async function createDriveBackupFile(token: string, text: string): Promise<string> {
  const boundary = "moonlitdiaryboundary";
  const metadata = { name: DRIVE_BACKUP_FILE_NAME, mimeType: "text/plain" };
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n` +
    `--${boundary}--`;
  const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!res.ok) throw new Error(`Drive create failed: ${res.status}`);
  const data = (await res.json()) as { id: string };
  localStorage.setItem(DRIVE_FILE_ID_STORAGE_KEY, data.id);
  return data.id;
}

async function updateDriveBackupFile(token: string, fileId: string, text: string): Promise<void> {
  const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/plain; charset=UTF-8" },
    body: text,
  });
  if (res.status === 404) {
    localStorage.removeItem(DRIVE_FILE_ID_STORAGE_KEY);
    throw new Error("DRIVE_FILE_MISSING");
  }
  if (!res.ok) throw new Error(`Drive update failed: ${res.status}`);
}

async function upsertDriveBackupFile(token: string, text: string): Promise<void> {
  const existingId = await findExistingDriveFileId(token);
  if (!existingId) {
    await createDriveBackupFile(token, text);
    return;
  }
  try {
    await updateDriveBackupFile(token, existingId, text);
  } catch (error) {
    if ((error as Error).message === "DRIVE_FILE_MISSING") {
      await createDriveBackupFile(token, text);
      return;
    }
    throw error;
  }
}

function DriveBackupPanel({
  status,
  error,
  lastSynced,
  configured,
  gisReady,
  onConnect,
  onDisconnect,
  onSyncNow,
  onClose,
}: {
  status: DriveStatus;
  error: string;
  lastSynced: string | null;
  configured: boolean;
  gisReady: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onSyncNow: () => void;
  onClose: () => void;
}) {
  const isConnected = status === "connected" || status === "synced" || status === "syncing";
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 backdrop-blur-md animate-fade-in"
      onClick={onClose}
    >
      <div
        className="relative w-[min(92vw,28rem)] rounded-[2rem] border border-white/10 bg-slate-950/95 p-6 shadow-2xl shadow-black/60 backdrop-blur-2xl animate-float-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.4em] text-cyan-200/60">Backup</p>
            <h2 className="mt-1 text-2xl font-semibold text-white">Google Drive</h2>
          </div>
          <button type="button" onClick={onClose} className="round-button !px-3 !py-2" aria-label="Close">
            X
          </button>
        </div>

        {!configured ? (
          <p className="mt-5 text-sm text-amber-200/80">
            Google Drive isn't set up for this deployment yet. Add a{" "}
            <code className="rounded bg-white/10 px-1 py-0.5">VITE_GOOGLE_CLIENT_ID</code> secret and redeploy.
          </p>
        ) : (
          <>
            <p className="mt-5 text-sm text-slate-300/80">
              When connected, a plain-text copy of every entry (decrypted, readable) is written to a file named{" "}
              <span className="text-slate-100">"{DRIVE_BACKUP_FILE_NAME}"</span> in your Google Drive, updated every
              time you save.
            </p>
            <div className="mt-5 flex items-center gap-2 text-sm">
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  status === "synced" || status === "connected"
                    ? "bg-emerald-400"
                    : status === "syncing" || status === "connecting"
                      ? "bg-amber-300 animate-pulse"
                      : status === "error"
                        ? "bg-rose-400"
                        : "bg-white/30",
                )}
              />
              <span className="text-slate-200">
                {status === "disconnected" && "Not connected"}
                {status === "connecting" && "Connecting..."}
                {status === "connected" && "Connected - will back up on next save"}
                {status === "syncing" && "Backing up..."}
                {status === "synced" && "Backed up"}
                {status === "error" && "Error"}
              </span>
            </div>
            {lastSynced ? (
              <p className="mt-1 text-xs text-slate-400">Last backed up {new Date(lastSynced).toLocaleString()}</p>
            ) : null}
            {error ? <p className="mt-2 text-sm text-rose-300/90">{error}</p> : null}
            <div className="mt-6 flex gap-2">
              {isConnected ? (
                <>
                  <button type="button" onClick={onSyncNow} className="nav-button-primary flex-1">
                    Back up now
                  </button>
                  <button
                    type="button"
                    onClick={onDisconnect}
                    className="nav-button text-rose-300/80 hover:bg-rose-500/10"
                  >
                    Disconnect
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={onConnect}
                  disabled={!gisReady}
                  className={cn("nav-button-primary flex-1", !gisReady && "opacity-50 cursor-wait")}
                >
                  {gisReady ? "Connect Google Drive" : "Loading Google Sign-in…"}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ==========================================================================
 CRYPTO + GITHUB HELPERS
 ========================================================================== */
async function encryptVault(vault: VaultData, passphrase: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveVaultKey(passphrase, salt, PBKDF2_ITERATIONS);
  const plaintext = new TextEncoder().encode(JSON.stringify(vault));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  const file: EncryptedVaultFile = {
    kind: "moonlit-diary-encrypted-vault",
    version: 1,
    crypto: {
      name: "AES-GCM",
      kdf: "PBKDF2",
      hash: "SHA-256",
      iterations: PBKDF2_ITERATIONS,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
    },
    payload: bytesToBase64(new Uint8Array(encrypted)),
  };
  return JSON.stringify(file, null, 2);
}

async function openVaultText(text: string, passphrase: string): Promise<VaultData> {
  let parsed: EncryptedVaultFile | VaultData;
  try {
    parsed = JSON.parse(text) as EncryptedVaultFile | VaultData;
  } catch {
    throw new Error("The vault file on GitHub isn't valid JSON, so it can't be opened. Nothing was changed.");
  }
  return openVaultFile(parsed, passphrase);
}

async function openVaultFile(file: EncryptedVaultFile | VaultData, passphrase: string): Promise<VaultData> {
  if (isEncryptedVaultFile(file)) {
    const salt = base64ToBytes(file.crypto.salt);
    const iv = base64ToBytes(file.crypto.iv);
    const encrypted = base64ToBytes(file.payload);
    const key = await deriveVaultKey(passphrase, salt, file.crypto.iterations);
    let decryptedJson: unknown;
    try {
      const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, encrypted);
      decryptedJson = JSON.parse(new TextDecoder().decode(decrypted));
    } catch {
      throw new Error("Could not unlock the vault. Check your passphrase.");
    }
    return normalizeVault(decryptedJson);
  }
  return normalizeVault(file);
}

function isEncryptedVaultFile(file: EncryptedVaultFile | VaultData): file is EncryptedVaultFile {
  return "kind" in file && file.kind === "moonlit-diary-encrypted-vault";
}

const MOOD_IDS = new Set<string>(MOODS.map((mood) => mood.id));
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Turns whatever a vault file contains into a well-formed entry. Old/other versions of the app
 *  may have saved entries with missing fields (no attachments array, a different date field, an
 *  unknown mood...). Previously such an entry either rendered nowhere (no `date`) or crashed the
 *  screen (`entry.attachments.length` on undefined). Unknown extra fields are preserved. */
function normalizeEntry(raw: unknown, fallbackKey?: string): DiaryEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const now = new Date().toISOString();

  let date = "";
  for (const candidate of [item.date, item.dateKey, item.day, fallbackKey]) {
    if (typeof candidate === "string" && ISO_DAY.test(candidate.slice(0, 10))) {
      date = candidate.slice(0, 10);
      break;
    }
  }
  if (!date) {
    const stamp = asText(item.createdAt) || asText(item.updatedAt);
    if (stamp && !Number.isNaN(Date.parse(stamp))) date = dateToKey(new Date(stamp));
  }
  if (!date) return null;

  const attachments: Attachment[] = Array.isArray(item.attachments)
    ? item.attachments
        .filter((a): a is Record<string, unknown> => Boolean(a) && typeof a === "object")
        .map((a) => ({
          ...a,
          id: asText(a.id) || createId(),
          name: asText(a.name) || "attachment",
          type: asText(a.type),
          size: Number(a.size) || 0,
          dataUrl: asText(a.dataUrl),
          addedAt: asText(a.addedAt) || now,
        }))
    : [];

  return {
    ...item,
    id: asText(item.id) || createId(),
    date,
    title: asText(item.title),
    mood: (MOOD_IDS.has(asText(item.mood)) ? item.mood : "meh") as MoodId,
    bodyHtml: asText(item.bodyHtml) || asText(item.body) || asText(item.content) || asText(item.html),
    dailyWin: asText(item.dailyWin),
    attachments,
    createdAt: asText(item.createdAt) || now,
    updatedAt: asText(item.updatedAt) || asText(item.createdAt) || now,
  } as DiaryEntry;
}

function normalizeVault(raw: unknown): VaultData {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawEntries = source.entries;
  const entries: DiaryEntry[] = [];
  const orphans: unknown[] = Array.isArray(source.orphans) ? [...source.orphans] : [];

  if (Array.isArray(rawEntries) || (rawEntries && typeof rawEntries === "object")) {
    const pairs: Array<[string | undefined, unknown]> = Array.isArray(rawEntries)
      ? rawEntries.map((value) => [undefined, value])
      : Object.entries(rawEntries as Record<string, unknown>);
    for (const [key, value] of pairs) {
      const entry = normalizeEntry(value, key);
      if (entry) entries.push(entry);
      else orphans.push(value);
    }
  } else {
    // No entries list at all. Treating that as "empty diary" is how data gets wiped by the next
    // save, so refuse instead of guessing.
    const otherKeys = Object.keys(source).filter((key) => !["version", "updatedAt", "orphans"].includes(key));
    if (otherKeys.length > 0) {
      throw new Error(
        `The vault unlocked, but its layout (${otherKeys.slice(0, 6).join(", ")}) isn't one this version of the app understands. Nothing was changed.`,
      );
    }
  }

  entries.sort((a, b) => a.date.localeCompare(b.date));
  return {
    ...source,
    version: 1,
    updatedAt: asText(source.updatedAt) || new Date().toISOString(),
    entries,
    ...(orphans.length > 0 ? { orphans } : {}),
  } as VaultData;
}

async function deriveVaultKey(passphrase: string, salt: Uint8Array, iterations: number) {
  const keyMaterial = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  const saltBuffer = new Uint8Array(salt).buffer as ArrayBuffer;
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: saltBuffer, iterations, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function fetchGitHubVaultFile(
  config: GitHubConfig,
  ref?: string,
): Promise<{ exists: boolean; sha: string | null; text: string }> {
  // Always pin the branch (or a specific commit). Without ?ref= GitHub reads the repo's DEFAULT
  // branch while saves go to config.branch, so the two could silently disagree.
  const url = gitHubContentUrl(config, ref ?? config.branch);
  const response = await fetch(url, { headers: githubHeaders(config), cache: "no-store" });
  if (response.status === 404) return { exists: false, sha: null, text: "" };
  if (!response.ok) throw new Error(await githubErrorMessage(response));
  const data = (await response.json()) as { content?: string; encoding?: string; sha?: string; download_url?: string };
  if (data.content && data.encoding === "base64") {
    return { exists: true, sha: data.sha ?? null, text: base64ToString(data.content.replace(/\s/g, "")) };
  }
  if (data.sha) {
    // File is over the 1MB inline-content limit. Don't follow download_url to
    // raw.githubusercontent.com - that domain doesn't support CORS with an
    // Authorization header, so the browser's preflight fails. Instead, re-request
    // the same api.github.com endpoint using the raw media type, which does
    // support CORS with our auth header.
    const rawResponse = await fetch(url, {
      headers: { ...githubHeaders(config), Accept: "application/vnd.github.raw+json" },
      cache: "no-store",
    });
    if (!rawResponse.ok) throw new Error(await githubErrorMessage(rawResponse));
    return { exists: true, sha: data.sha, text: await rawResponse.text() };
  }
  return { exists: true, sha: data.sha ?? null, text: "" };
}

async function putGitHubVaultFile(
  config: GitHubConfig,
  text: string,
  sha: string | null,
  message: string,
): Promise<{ sha: string | null }> {
  const body: { message: string; content: string; branch: string; sha?: string } = {
    message,
    content: stringToBase64(text),
    branch: config.branch,
  };
  if (sha) body.sha = sha;
  const response = await fetch(gitHubContentUrl(config), {
    method: "PUT",
    headers: githubHeaders(config),
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await githubErrorMessage(response));
  const data = (await response.json()) as { content?: { sha?: string } };
  return { sha: data.content?.sha ?? null };
}

function gitHubContentUrl(config: GitHubConfig, ref?: string) {
  const encodedPath = config.path.split("/").map(encodeURIComponent).join("/");
  const base = `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${encodedPath}`;
  return ref ? `${base}?ref=${encodeURIComponent(ref)}` : base;
}

/** Previous commits that touched the vault file, newest first. */
async function fetchVaultHistory(config: GitHubConfig): Promise<VaultVersion[]> {
  const params = new URLSearchParams({ sha: config.branch, path: config.path, per_page: "60" });
  const url = `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/commits?${params.toString()}`;
  const response = await fetch(url, { headers: githubHeaders(config), cache: "no-store" });
  if (!response.ok) throw new Error(await githubErrorMessage(response));
  const data = (await response.json()) as Array<{
    sha: string;
    commit?: { message?: string; committer?: { date?: string }; author?: { date?: string } };
  }>;
  return data.map((item) => ({
    sha: item.sha,
    date: item.commit?.committer?.date ?? item.commit?.author?.date ?? "",
    message: (item.commit?.message ?? "").split("\n")[0],
  }));
}

/** The vault file's raw text exactly as it was at one commit. */
async function fetchVaultTextAtCommit(config: GitHubConfig, sha: string): Promise<string> {
  const response = await fetch(gitHubContentUrl(config, sha), {
    headers: { ...githubHeaders(config), Accept: "application/vnd.github.raw+json" },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(await githubErrorMessage(response));
  return response.text();
}

function githubHeaders(config: GitHubConfig): HeadersInit {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${config.token}`,
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function githubErrorMessage(response: Response) {
  try {
    const data = (await response.json()) as { message?: string };
    return `GitHub ${response.status}: ${data.message ?? response.statusText}`;
  } catch {
    return `GitHub ${response.status}: ${response.statusText}`;
  }
}

function stringToBase64(value: string) {
  return bytesToBase64(new TextEncoder().encode(value));
}

function base64ToString(value: string) {
  return new TextDecoder().decode(base64ToBytes(value));
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/* ==========================================================================
 DATE + TAG HELPERS
 ========================================================================== */
function dateToKey(date: Date) {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function keyToDate(key: string) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function addMonths(date: Date, amount: number) {
  return new Date(date.getFullYear(), date.getMonth() + amount, 1);
}

function formatDateLong(key: string) {
  return new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(
    keyToDate(key),
  );
}

function buildMonthCells(monthDate: Date) {
  const year = monthDate.getFullYear();
  const month = monthDate.getMonth();
  const firstDay = new Date(year, month, 1);
  const gridStart = new Date(year, month, 1 - firstDay.getDay());
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index);
    return {
      date,
      dateKey: dateToKey(date),
      day: date.getDate(),
      inCurrentMonth: date.getMonth() === month,
    };
  });
}

function createId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function htmlToText(html: string) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeHtml(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll("script,style,iframe,object,embed,link,meta").forEach((node) => node.remove());
  const allowedTags = new Set([
    "A",
    "B",
    "BLOCKQUOTE",
    "BR",
    "DIV",
    "EM",
    "H1",
    "H2",
    "H3",
    "I",
    "LI",
    "OL",
    "P",
    "SPAN",
    "STRONG",
    "U",
    "UL",
  ]);
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_ELEMENT);
  const elements: Element[] = [];
  while (walker.nextNode()) elements.push(walker.currentNode as Element);
  elements.forEach((element) => {
    if (!allowedTags.has(element.tagName)) {
      const wrapper = document.createElement("span");
      wrapper.innerHTML = element.innerHTML;
      element.replaceWith(...Array.from(wrapper.childNodes));
      return;
    }
    Array.from(element.attributes).forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      const isSafeLinkAttribute = element.tagName === "A" && ["href", "target", "rel"].includes(name);
      if (name.startsWith("on") || name === "style" || !isSafeLinkAttribute) {
        element.removeAttribute(attribute.name);
      }
    });
    if (element.tagName === "A") {
      const href = element.getAttribute("href") ?? "";
      if (href && !/^(https?:|mailto:|tel:|#)/i.test(href)) element.removeAttribute("href");
      element.setAttribute("target", "_blank");
      element.setAttribute("rel", "noreferrer");
    }
  });
  return template.innerHTML;
}

function sanitizeHtmlWithTagChips(html: string) {
  const safeHtml = sanitizeHtml(html);
  const template = document.createElement("template");
  template.innerHTML = safeHtml;

  const textNodes: Text[] = [];
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);

  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;

    // Don't modify links.
    if (parent?.closest("a")) continue;

    if (/#([\p{L}\p{N}_-]+)/u.test(node.nodeValue || "")) {
      textNodes.push(node);
    }
  }

  textNodes.forEach((node) => {
    const text = node.nodeValue || "";
    const regex = /#([\p{L}\p{N}_-]+)/gu;
    const fragment = document.createDocumentFragment();

    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }

      const chip = document.createElement("span");
      chip.textContent = match[0];
      chip.setAttribute(
        "style",
        [
          "display:inline-flex",
          "align-items:center",
          "vertical-align:baseline",
          "margin:0 0.1rem",
          "padding:0.08rem 0.45rem",
          "border-radius:9999px",
          "border:1px solid rgba(34,211,238,0.25)",
          "background:rgba(6,182,212,0.10)",
          "color:rgb(165,243,252)",
          "font-size:0.86em",
          "font-weight:600",
          "line-height:1.45",
          "box-shadow:0 0 14px rgba(34,211,238,0.10)",
        ].join(";"),
      );

      fragment.appendChild(chip);
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
    }

    node.replaceWith(fragment);
  });

  return template.innerHTML;
}

function totalAttachmentBytes(attachments: Attachment[]) {
  return attachments.reduce((total, attachment) => total + attachment.size, 0);
}

function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const power = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const size = bytes / 1024 ** power;
  return `${size.toFixed(size >= 10 || power === 0 ? 0 : 1)} ${units[power]}`;
}

function filesToAttachments(files: FileList, onProgress?: (progress: string) => void): Promise<Attachment[]> {
  const fileArray = Array.from(files);
  const totalSize = fileArray.reduce((sum, f) => sum + f.size, 0);
  if (totalSize > 10 * 1024 * 1024 && onProgress) onProgress(`Loading ${fileArray.length} file(s)...`);
  return Promise.all(
    fileArray.map(
      (file) =>
        new Promise<Attachment>((resolve, reject) => {
          if (file.size > MAX_FILE_SIZE_BYTES) {
            reject(new Error(`${file.name} exceeds the 500MB limit.`));
            return;
          }
          const reader = new FileReader();
          if (file.size > 50 * 1024 * 1024 && onProgress) {
            onProgress(`Loading ${file.name} (${formatBytes(file.size)})...`);
          }
          reader.onload = () => {
            resolve({
              id: createId(),
              name: file.name,
              type: file.type || "application/octet-stream",
              size: file.size,
              dataUrl: String(reader.result),
              addedAt: new Date().toISOString(),
            });
          };
          reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
          reader.readAsDataURL(file);
        }),
    ),
  );
}

/**
 * Extract every unique #hashtag found in the entry body / title.
 * Used both to populate the tag picker dropdown AND to render the tag chips.
 * Strips the leading `#`, lowercases, and de-duplicates.
 */
function extractManualTags(html: string, title: string): string[] {
  const plain = htmlToText(html);
  const combined = `${title || ""} ${plain}`.toLowerCase();
  if (!combined.trim()) return [];
  const matches = combined.match(/#([\p{L}\p{N}_-]+)/gu) || [];
  const set = new Set<string>();
  matches.forEach((m) => {
    const clean = m.replace(/^#/, "").trim();
    if (clean) set.add(clean);
  });
  return Array.from(set).slice(0, 24);
}

/* ==========================================================================
 LIGHTBOX VIEWER
 ========================================================================== */
function LightboxViewer({
  attachments,
  currentIndex,
  onClose,
  onPrev,
  onNext,
}: {
  attachments: Attachment[];
  currentIndex: number;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  const currentAttachment = attachments[currentIndex];
  const touchStartX = useRef<number | null>(null);
  const touchEndX = useRef<number | null>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") onPrev();
      if (e.key === "ArrowRight") onNext();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, onPrev, onNext]);

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, []);

  function handleTouchStart(e: ReactTouchEvent) {
    touchStartX.current = e.changedTouches[0].screenX;
    touchEndX.current = null;
  }
  function handleTouchMove(e: ReactTouchEvent) {
    touchEndX.current = e.changedTouches[0].screenX;
  }
  function handleTouchEnd() {
    if (!touchStartX.current || !touchEndX.current) return;
    const diff = touchStartX.current - touchEndX.current;
    const minSwipeDistance = 50;
    if (Math.abs(diff) > minSwipeDistance) {
      if (diff > 0) onNext();
      else onPrev();
    }
    touchStartX.current = null;
    touchEndX.current = null;
  }

  function downloadCurrent() {
    if (!currentAttachment) return;
    const link = document.createElement("a");
    link.href = currentAttachment.dataUrl;
    link.download = currentAttachment.name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  if (!currentAttachment) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 backdrop-blur-sm animate-fade-in"
      onClick={onClose}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      <div className="absolute top-0 left-0 right-0 z-10 flex items-center justify-between p-4 bg-gradient-to-b from-black/70 to-transparent">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="flex items-center gap-2 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 px-4 py-2 text-white transition backdrop-blur-md"
        >
          <span className="text-lg leading-none">&lt;</span>
          <span className="text-sm font-medium">Back</span>
        </button>
        <div className="flex items-center gap-2">
          <span className="text-white/70 text-sm font-mono bg-black/40 px-3 py-1.5 rounded-full backdrop-blur-md">
            {currentIndex + 1} / {attachments.length}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              downloadCurrent();
            }}
            className="flex items-center gap-2 rounded-full bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/30 px-4 py-2 text-cyan-100 transition backdrop-blur-md"
          >
            <span className="text-sm font-medium">Download</span>
          </button>
        </div>
      </div>
      {attachments.length > 1 ? (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPrev();
            }}
            className="absolute left-4 top-1/2 -translate-y-1/2 z-10 flex h-12 w-12 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 border border-white/20 text-white text-2xl transition backdrop-blur-md md:h-14 md:w-14"
            aria-label="Previous"
          >
            &lt;
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onNext();
            }}
            className="absolute right-4 top-1/2 -translate-y-1/2 z-10 flex h-12 w-12 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 border border-white/20 text-white text-2xl transition backdrop-blur-md md:h-14 md:w-14"
            aria-label="Next"
          >
            &gt;
          </button>
        </>
      ) : null}
      <div className="absolute bottom-4 left-0 right-0 z-10 text-center px-4">
        <p className="text-white/80 text-sm truncate max-w-2xl mx-auto bg-black/50 inline-block px-4 py-2 rounded-full backdrop-blur-md">
          {currentAttachment.name}{" "}
          <span className="text-white/50 ml-2 text-xs">({formatBytes(currentAttachment.size)})</span>
        </p>
      </div>
      <div
        className="relative max-w-[95vw] max-h-[80vh] flex items-center justify-center"
        onClick={(e) => e.stopPropagation()}
      >
        {currentAttachment.type.startsWith("image/") ? (
          <img
            src={currentAttachment.dataUrl}
            alt={currentAttachment.name}
            className="max-w-full max-h-[80vh] object-contain select-none"
            draggable={false}
          />
        ) : currentAttachment.type.startsWith("video/") ? (
          <video
            src={currentAttachment.dataUrl}
            controls
            autoPlay
            className="max-w-full max-h-[80vh] object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <div className="p-8 text-white/80 bg-white/10 rounded-2xl">
            <p className="text-center">Preview not available for this file type.</p>
            <p className="center text-sm mt-2 text-white/50">Use download button to save.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}
