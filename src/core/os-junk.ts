export type OsJunkOrigin = "macos" | "windows" | "linux" | "nas";

export type OsJunkTier = "regenerable" | "trash-or-snapshot";

export interface OsJunkRule {
  readonly id: string;
  readonly displayPattern: string;
  readonly origin: OsJunkOrigin;
  readonly tier: OsJunkTier;
  readonly kind: "file" | "dir" | "both";
  readonly match: (name: string, isDir: boolean) => boolean;
}

export interface OsJunkMatchOptions {
  /** Whether AppleDouble `._*` sidecar files match. Default: true. */
  readonly includeAppleDouble?: boolean;
  /** Whether OS and NAS trash/snapshot directories match. Default: true. */
  readonly includeTrashAndSnapshots?: boolean;
}

const APPLE_DOUBLE_RULE_ID = "macos.apple-double-file";

function matchesKind(kind: OsJunkRule["kind"], isDir: boolean): boolean {
  if (kind === "both") return true;
  return kind === "dir" ? isDir : !isDir;
}

function exactRule(
  id: string,
  displayPattern: string,
  origin: OsJunkOrigin,
  tier: OsJunkTier,
  kind: OsJunkRule["kind"],
  targetLower: string,
): OsJunkRule {
  return {
    id,
    displayPattern,
    origin,
    tier,
    kind,
    match: (name, isDir) =>
      matchesKind(kind, isDir) && name.normalize("NFC").toLowerCase() === targetLower,
  };
}

function regexRule(
  id: string,
  displayPattern: string,
  origin: OsJunkOrigin,
  tier: OsJunkTier,
  kind: OsJunkRule["kind"],
  pattern: RegExp,
): OsJunkRule {
  return {
    id,
    displayPattern,
    origin,
    tier,
    kind,
    match: (name, isDir) =>
      matchesKind(kind, isDir) && pattern.test(name.normalize("NFC")),
  };
}

function nonEmptySuffixRule(
  id: string,
  displayPattern: string,
  origin: OsJunkOrigin,
  tier: OsJunkTier,
  kind: OsJunkRule["kind"],
  suffixLower: string,
): OsJunkRule {
  return {
    id,
    displayPattern,
    origin,
    tier,
    kind,
    match: (name, isDir) => {
      if (!matchesKind(kind, isDir)) return false;
      const lower = name.normalize("NFC").toLowerCase();
      return lower.length > suffixLower.length && lower.endsWith(suffixLower);
    },
  };
}

/**
 * Canonical built-in OS and NAS system artifact rules.
 *
 * Matching normalizes names to NFC and compares case-insensitively while
 * preserving exact platform syntax (for example literal `Icon\r`, never `Icon?`).
 * Obsolete non-dot names that collide with ordinary user folders (such as
 * `RECYCLER/`, `RECYCLED/`, `Desktop DB`, `Desktop DF`, `.MobileBackups/`) are
 * intentionally excluded, as are cloud placeholders, editor temp/backup files,
 * sync-client metadata, disk-recovery folders, and developer build folders.
 */
export const OS_JUNK_RULES: readonly OsJunkRule[] = Object.freeze([
  // macOS (regenerable)
  exactRule("macos.ds-store", ".DS_Store", "macos", "regenerable", "both", ".ds_store"),
  {
    id: APPLE_DOUBLE_RULE_ID,
    displayPattern: "._*",
    origin: "macos",
    tier: "regenerable",
    kind: "file",
    match: (name, isDir) => {
      if (isDir) return false;
      const normalized = name.normalize("NFC");
      return normalized.startsWith("._") && normalized.length > 2;
    },
  },
  exactRule("macos.macosx-dir", "__MACOSX/", "macos", "regenerable", "dir", "__macosx"),
  exactRule("macos.icon-cr", "Icon\\r", "macos", "regenerable", "file", "icon\r"),
  exactRule("macos.localized", ".localized", "macos", "regenerable", "file", ".localized"),
  exactRule("macos.ls-override", ".LSOverride", "macos", "regenerable", "file", ".lsoverride"),
  exactRule("macos.apple-double-dir", ".AppleDouble/", "macos", "regenerable", "dir", ".appledouble"),
  exactRule("macos.spotlight-v100", ".Spotlight-V100/", "macos", "regenerable", "dir", ".spotlight-v100"),
  exactRule("macos.fseventsd", ".fseventsd/", "macos", "regenerable", "dir", ".fseventsd"),
  exactRule("macos.temporary-items", ".TemporaryItems/", "macos", "regenerable", "dir", ".temporaryitems"),
  exactRule(
    "macos.document-revisions-v100",
    ".DocumentRevisions-V100/",
    "macos",
    "regenerable",
    "dir",
    ".documentrevisions-v100",
  ),
  exactRule("macos.volume-icon", ".VolumeIcon.icns", "macos", "regenerable", "file", ".volumeicon.icns"),
  exactRule(
    "macos.metadata-never-index",
    ".metadata_never_index",
    "macos",
    "regenerable",
    "file",
    ".metadata_never_index",
  ),
  exactRule(
    "macos.timemachine-donotpresent",
    ".com.apple.timemachine.donotpresent",
    "macos",
    "regenerable",
    "file",
    ".com.apple.timemachine.donotpresent",
  ),
  exactRule(
    "macos.timemachine-supported",
    ".com.apple.timemachine.supported",
    "macos",
    "regenerable",
    "file",
    ".com.apple.timemachine.supported",
  ),
  exactRule("macos.apdisk", ".apdisk", "macos", "regenerable", "file", ".apdisk"),
  exactRule("macos.apple-db", ".AppleDB", "macos", "regenerable", "both", ".appledb"),
  exactRule("macos.apple-desktop", ".AppleDesktop", "macos", "regenerable", "both", ".appledesktop"),
  exactRule(
    "macos.network-trash-folder",
    "Network Trash Folder/",
    "macos",
    "regenerable",
    "dir",
    "network trash folder",
  ),
  exactRule(
    "macos.temporary-items-classic",
    "Temporary Items/",
    "macos",
    "regenerable",
    "dir",
    "temporary items",
  ),

  // Windows (regenerable)
  exactRule("windows.thumbs-db", "Thumbs.db", "windows", "regenerable", "file", "thumbs.db"),
  exactRule("windows.desktop-ini", "desktop.ini", "windows", "regenerable", "file", "desktop.ini"),
  exactRule("windows.ehthumbs-db", "ehthumbs.db", "windows", "regenerable", "file", "ehthumbs.db"),
  exactRule(
    "windows.ehthumbs-vista-db",
    "ehthumbs_vista.db",
    "windows",
    "regenerable",
    "file",
    "ehthumbs_vista.db",
  ),
  exactRule(
    "windows.system-volume-information",
    "System Volume Information/",
    "windows",
    "regenerable",
    "dir",
    "system volume information",
  ),
  exactRule("windows.pagefile-sys", "pagefile.sys", "windows", "regenerable", "file", "pagefile.sys"),
  exactRule("windows.hiberfil-sys", "hiberfil.sys", "windows", "regenerable", "file", "hiberfil.sys"),
  exactRule("windows.swapfile-sys", "swapfile.sys", "windows", "regenerable", "file", "swapfile.sys"),
  exactRule("windows.dump-stack-log", "DumpStack.log", "windows", "regenerable", "file", "dumpstack.log"),
  exactRule(
    "windows.dump-stack-log-tmp",
    "DumpStack.log.tmp",
    "windows",
    "regenerable",
    "file",
    "dumpstack.log.tmp",
  ),

  // Linux (regenerable)
  exactRule("linux.directory", ".directory", "linux", "regenerable", "file", ".directory"),
  regexRule("linux.nfs-silly-rename", ".nfs*", "linux", "regenerable", "file", /^\.nfs[0-9a-f]{8,}$/i),
  regexRule("linux.fuse-hidden", ".fuse_hidden*", "linux", "regenerable", "file", /^\.fuse_hidden[0-9a-f]+$/i),
  exactRule("linux.xdg-volume-info", ".xdg-volume-info", "linux", "regenerable", "file", ".xdg-volume-info"),

  // NAS (regenerable)
  exactRule("nas.ea-dir", "@eaDir/", "nas", "regenerable", "dir", "@eadir"),
  exactRule("nas.qnap-thumb", ".@__thumb/", "nas", "regenerable", "dir", ".@__thumb"),
  nonEmptySuffixRule(
    "nas.syno-ea-stream",
    "*@SynoEAStream",
    "nas",
    "regenerable",
    "file",
    "@synoeastream",
  ),
  nonEmptySuffixRule(
    "nas.syno-resource",
    "*@SynoResource",
    "nas",
    "regenerable",
    "file",
    "@synoresource",
  ),
  exactRule(
    "nas.synology-working-directory",
    ".SynologyWorkingDirectory/",
    "nas",
    "regenerable",
    "dir",
    ".synologyworkingdirectory",
  ),
  exactRule("nas.tmp", "@tmp/", "nas", "regenerable", "dir", "@tmp"),

  // Trash & Snapshots (trash-or-snapshot, all dir)
  exactRule("macos.trash", ".Trash/", "macos", "trash-or-snapshot", "dir", ".trash"),
  exactRule("macos.trashes", ".Trashes/", "macos", "trash-or-snapshot", "dir", ".trashes"),
  exactRule("windows.recycle-bin", "$RECYCLE.BIN/", "windows", "trash-or-snapshot", "dir", "$recycle.bin"),
  regexRule("linux.trash-uid", ".Trash-*/", "linux", "trash-or-snapshot", "dir", /^\.trash-[0-9]+$/i),
  exactRule("nas.recycle", "#recycle/", "nas", "trash-or-snapshot", "dir", "#recycle"),
  exactRule("nas.snapshot-hash", "#snapshot/", "nas", "trash-or-snapshot", "dir", "#snapshot"),
  exactRule("nas.recycle-at", "@Recycle/", "nas", "trash-or-snapshot", "dir", "@recycle"),
  exactRule(
    "nas.recently-snapshot",
    "@Recently-Snapshot/",
    "nas",
    "trash-or-snapshot",
    "dir",
    "@recently-snapshot",
  ),
  exactRule("nas.snapshot-tilde", "~snapshot/", "nas", "trash-or-snapshot", "dir", "~snapshot"),
  exactRule("nas.snapshot-dot", ".snapshot/", "nas", "trash-or-snapshot", "dir", ".snapshot"),
  exactRule("nas.zfs", ".zfs/", "nas", "trash-or-snapshot", "dir", ".zfs"),
]);

/**
 * Return the sibling filename for a macOS AppleDouble `._<name>` entry, or
 * `null` if `name` does not start with `._` followed by at least one character.
 *
 * The suffix is returned verbatim so callers can check exact on-disk sibling
 * names (for example NFD entries returned by directory reads) without mutating them.
 */
export function appleDoubleSiblingName(name: string): string | null {
  if (!name.startsWith("._") || name.length <= 2) {
    return null;
  }
  return name.slice(2);
}

/**
 * Return the first canonical OS/NAS junk rule matching `name` and entry kind,
 * or `null` when no enabled rule matches.
 */
export function matchOsJunk(
  name: string,
  isDir: boolean,
  options: OsJunkMatchOptions = {},
): OsJunkRule | null {
  const { includeAppleDouble = true, includeTrashAndSnapshots = true } = options;
  for (const rule of OS_JUNK_RULES) {
    if (!includeAppleDouble && rule.id === APPLE_DOUBLE_RULE_ID) continue;
    if (!includeTrashAndSnapshots && rule.tier === "trash-or-snapshot") continue;
    if (rule.match(name, isDir)) return rule;
  }
  return null;
}

/**
 * Return whether `name` matches any enabled canonical OS/NAS junk rule.
 */
export function isOsJunkName(
  name: string,
  isDir = false,
  options?: OsJunkMatchOptions,
): boolean {
  return matchOsJunk(name, isDir, options) !== null;
}

/**
 * Return whether `name` matches a canonical OS or NAS trash/snapshot directory.
 */
export function isOsTrashOrSnapshotDir(name: string): boolean {
  return matchOsJunk(name, true)?.tier === "trash-or-snapshot";
}
