import { describe, expect, it } from "vitest";
import {
  OS_JUNK_RULES,
  appleDoubleSiblingName,
  isOsJunkName,
  isOsTrashOrSnapshotDir,
  matchOsJunk,
  type OsJunkOrigin,
  type OsJunkTier,
} from "../../src/core/index.js";

const REGENERABLE_CASES: readonly (readonly [string, boolean, OsJunkOrigin, string])[] = [
  // macOS
  [".DS_Store", false, "macos", ".DS_Store"],
  [".ds_store", true, "macos", ".DS_Store"],
  ["._photo.jpg", false, "macos", "._*"],
  ["._cafe\u0301.jpg", false, "macos", "._*"],
  ["__MACOSX", true, "macos", "__MACOSX/"],
  ["__macosx", true, "macos", "__MACOSX/"],
  ["Icon\r", false, "macos", "Icon\\r"],
  ["icon\r", false, "macos", "Icon\\r"],
  [".localized", false, "macos", ".localized"],
  [".LOCALIZED", false, "macos", ".localized"],
  [".LSOverride", false, "macos", ".LSOverride"],
  [".AppleDouble", true, "macos", ".AppleDouble/"],
  [".Spotlight-V100", true, "macos", ".Spotlight-V100/"],
  [".fseventsd", true, "macos", ".fseventsd/"],
  [".TemporaryItems", true, "macos", ".TemporaryItems/"],
  [".DocumentRevisions-V100", true, "macos", ".DocumentRevisions-V100/"],
  [".VolumeIcon.icns", false, "macos", ".VolumeIcon.icns"],
  [".metadata_never_index", false, "macos", ".metadata_never_index"],
  [".com.apple.timemachine.donotpresent", false, "macos", ".com.apple.timemachine.donotpresent"],
  [".com.apple.timemachine.supported", false, "macos", ".com.apple.timemachine.supported"],
  [".apdisk", false, "macos", ".apdisk"],
  [".AppleDB", false, "macos", ".AppleDB"],
  [".appledb", true, "macos", ".AppleDB"],
  [".AppleDesktop", false, "macos", ".AppleDesktop"],
  [".appledesktop", true, "macos", ".AppleDesktop"],
  ["Network Trash Folder", true, "macos", "Network Trash Folder/"],
  ["network trash folder", true, "macos", "Network Trash Folder/"],
  ["Temporary Items", true, "macos", "Temporary Items/"],
  ["TEMPORARY ITEMS", true, "macos", "Temporary Items/"],

  // Windows
  ["Thumbs.db", false, "windows", "Thumbs.db"],
  ["THUMBS.DB", false, "windows", "Thumbs.db"],
  ["desktop.ini", false, "windows", "desktop.ini"],
  ["Desktop.INI", false, "windows", "desktop.ini"],
  ["ehthumbs.db", false, "windows", "ehthumbs.db"],
  ["ehthumbs_vista.db", false, "windows", "ehthumbs_vista.db"],
  ["System Volume Information", true, "windows", "System Volume Information/"],
  ["system volume information", true, "windows", "System Volume Information/"],
  ["pagefile.sys", false, "windows", "pagefile.sys"],
  ["hiberfil.sys", false, "windows", "hiberfil.sys"],
  ["swapfile.sys", false, "windows", "swapfile.sys"],
  ["DumpStack.log", false, "windows", "DumpStack.log"],
  ["DumpStack.log.tmp", false, "windows", "DumpStack.log.tmp"],

  // Linux
  [".directory", false, "linux", ".directory"],
  [".nfs0000000000abcdef0123", false, "linux", ".nfs*"],
  [".NFS1234ABCD", false, "linux", ".nfs*"],
  [".fuse_hidden00001a2b", false, "linux", ".fuse_hidden*"],
  [".FUSE_HIDDEN0A9F", false, "linux", ".fuse_hidden*"],
  [".xdg-volume-info", false, "linux", ".xdg-volume-info"],

  // NAS
  ["@eaDir", true, "nas", "@eaDir/"],
  ["@eadir", true, "nas", "@eaDir/"],
  [".@__thumb", true, "nas", ".@__thumb/"],
  [".@__THUMB", true, "nas", ".@__thumb/"],
  ["photo.jpg@SynoEAStream", false, "nas", "*@SynoEAStream"],
  ["cafe\u0301.jpg@synoeastream", false, "nas", "*@SynoEAStream"],
  ["photo.jpg@SynoResource", false, "nas", "*@SynoResource"],
  ["PHOTO.JPG@SYNORESOURCE", false, "nas", "*@SynoResource"],
  [".SynologyWorkingDirectory", true, "nas", ".SynologyWorkingDirectory/"],
  ["@tmp", true, "nas", "@tmp/"],
];

const TRASH_OR_SNAPSHOT_CASES: readonly (readonly [string, OsJunkOrigin, string])[] = [
  [".Trash", "macos", ".Trash/"],
  [".trash", "macos", ".Trash/"],
  [".Trashes", "macos", ".Trashes/"],
  [".TRASHES", "macos", ".Trashes/"],
  ["$RECYCLE.BIN", "windows", "$RECYCLE.BIN/"],
  ["$recycle.bin", "windows", "$RECYCLE.BIN/"],
  [".Trash-1000", "linux", ".Trash-*/"],
  [".trash-0", "linux", ".Trash-*/"],
  ["#recycle", "nas", "#recycle/"],
  ["#RECYCLE", "nas", "#recycle/"],
  ["#snapshot", "nas", "#snapshot/"],
  ["@Recycle", "nas", "@Recycle/"],
  ["@recycle", "nas", "@Recycle/"],
  ["@Recently-Snapshot", "nas", "@Recently-Snapshot/"],
  ["@recently-snapshot", "nas", "@Recently-Snapshot/"],
  ["~snapshot", "nas", "~snapshot/"],
  [".snapshot", "nas", ".snapshot/"],
  [".zfs", "nas", ".zfs/"],
  [".ZFS", "nas", ".zfs/"],
];

describe("core/os-junk", () => {
  it("defines unique rule ids with canonical tiers and no obsolete entries", () => {
    const ids = OS_JUNK_RULES.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);

    const patterns = OS_JUNK_RULES.map((rule) => rule.displayPattern);
    expect(patterns).not.toContain("RECYCLER/");
    expect(patterns).not.toContain("RECYCLED/");
    expect(patterns).not.toContain("Desktop DB");
    expect(patterns).not.toContain("Desktop DF");
    expect(patterns).not.toContain(".MobileBackups/");
    expect(patterns).not.toContain("Icon?");
    expect(patterns).toContain("Icon\\r");
    expect(Object.isFrozen(OS_JUNK_RULES)).toBe(true);
  });

  it("matches all regenerable OS and NAS entries case-insensitively with NFC normalization", () => {
    for (const [name, isDir, origin, displayPattern] of REGENERABLE_CASES) {
      const rule = matchOsJunk(name, isDir);
      expect(rule, `expected ${JSON.stringify(name)} (isDir=${isDir}) to match`).not.toBeNull();
      expect(rule?.origin).toBe(origin);
      expect(rule?.tier satisfies OsJunkTier | undefined).toBe("regenerable");
      expect(rule?.displayPattern).toBe(displayPattern);
      expect(isOsJunkName(name, isDir)).toBe(true);
      expect(isOsTrashOrSnapshotDir(name)).toBe(false);

      // NFC and NFD forms agree.
      const nfcRule = matchOsJunk(name.normalize("NFC"), isDir);
      expect(nfcRule?.id).toBe(rule?.id);
    }
  });

  it("matches all trash and snapshot directories case-insensitively and only for directories", () => {
    for (const [name, origin, displayPattern] of TRASH_OR_SNAPSHOT_CASES) {
      const rule = matchOsJunk(name, true);
      expect(rule, `expected ${JSON.stringify(name)} dir to match`).not.toBeNull();
      expect(rule?.origin).toBe(origin);
      expect(rule?.tier).toBe("trash-or-snapshot");
      expect(rule?.displayPattern).toBe(displayPattern);
      expect(isOsJunkName(name, true)).toBe(true);
      expect(isOsTrashOrSnapshotDir(name)).toBe(true);

      // Files sharing a trash/snapshot directory name must not match.
      expect(matchOsJunk(name, false)).toBeNull();
      expect(isOsJunkName(name, false)).toBe(false);
    }
  });

  it("matches literal Icon\\r only and enforces file/dir kinds and pattern boundaries", () => {
    expect(isOsJunkName("Icon\r")).toBe(true);
    expect(isOsJunkName("icon\r", false)).toBe(true);
    expect(isOsJunkName("Icon\r", true)).toBe(false);
    expect(isOsJunkName("Icon1")).toBe(false);
    expect(isOsJunkName("Icons")).toBe(false);
    expect(isOsJunkName("IconA")).toBe(false);
    expect(isOsJunkName("Icon\n")).toBe(false);
    expect(isOsJunkName("Icon")).toBe(false);

    // Boundary checks on prefix/suffix/regex rules.
    expect(isOsJunkName("._", false)).toBe(false);
    expect(isOsJunkName("._a", false)).toBe(true);
    expect(isOsJunkName("._a", true)).toBe(false);
    expect(isOsJunkName("@SynoEAStream", false)).toBe(false);
    expect(isOsJunkName("@SynoResource", false)).toBe(false);
    expect(isOsJunkName(".nfs1234567", false)).toBe(false); // 7 hex chars (< 8)
    expect(isOsJunkName(".nfs1234567g", false)).toBe(false); // non-hex
    expect(isOsJunkName(".fuse_hidden", false)).toBe(false);
    expect(isOsJunkName(".fuse_hiddenxyz", false)).toBe(false);
    expect(isOsJunkName(".Trash-", true)).toBe(false);
    expect(isOsJunkName(".Trash-abc", true)).toBe(false);

    // Dir-only regenerable rules must not match files; file-only must not match dirs.
    expect(isOsJunkName("@eaDir", false)).toBe(false);
    expect(isOsJunkName("__MACOSX", false)).toBe(false);
    expect(isOsJunkName("Thumbs.db", true)).toBe(false);
    expect(isOsJunkName("desktop.ini", true)).toBe(false);
  });

  it("never matches excluded legacy names, user files, cloud placeholders, or dev/sync/recovery paths", () => {
    const nonJunk: readonly (readonly [string, boolean])[] = [
      ["RECYCLER", true],
      ["RECYCLER", false],
      ["RECYCLED", true],
      ["Desktop DB", false],
      ["Desktop DF", false],
      [".MobileBackups", true],
      [".git", true],
      ["node_modules", true],
      ["photo.icloud", false],
      ["~$doc.docx", false],
      ["notes.bak", false],
      ["lost+found", true],
      ["FOUND.000", true],
      [".dropbox", false],
      [".stignore", false],
      [".stversions", true],
      ["report.tmp", false],
      ["draft.swp", false],
      ["notes.txt~", false],
      [".venv", true],
      ["target", true],
    ];

    for (const [name, isDir] of nonJunk) {
      expect(matchOsJunk(name, isDir), `expected ${name} (isDir=${isDir}) not to match`).toBeNull();
      expect(isOsJunkName(name, isDir)).toBe(false);
      expect(isOsTrashOrSnapshotDir(name)).toBe(false);
    }
  });

  it("respects includeAppleDouble and extracts sibling names verbatim", () => {
    expect(appleDoubleSiblingName("._photo.jpg")).toBe("photo.jpg");
    expect(appleDoubleSiblingName("._cafe\u0301.jpg")).toBe("cafe\u0301.jpg");
    expect(appleDoubleSiblingName("._")).toBeNull();
    expect(appleDoubleSiblingName("photo.jpg")).toBeNull();
    expect(appleDoubleSiblingName("")).toBeNull();

    expect(isOsJunkName("._photo.jpg", false, { includeAppleDouble: false })).toBe(false);
    expect(matchOsJunk("._photo.jpg", false, { includeAppleDouble: false })).toBeNull();
    expect(isOsJunkName("._photo.jpg", false, { includeAppleDouble: true })).toBe(true);
    // Other rules still match when includeAppleDouble is false.
    expect(isOsJunkName(".DS_Store", false, { includeAppleDouble: false })).toBe(true);
    expect(isOsJunkName("._photo.jpg@SynoEAStream", false, { includeAppleDouble: false })).toBe(
      true,
    );
  });

  it("respects includeTrashAndSnapshots without disabling regenerable directories", () => {
    expect(isOsJunkName(".Trash", true, { includeTrashAndSnapshots: false })).toBe(false);
    expect(isOsJunkName("$RECYCLE.BIN", true, { includeTrashAndSnapshots: false })).toBe(false);
    expect(isOsJunkName("#recycle", true, { includeTrashAndSnapshots: false })).toBe(false);
    expect(isOsJunkName("@Recycle", true, { includeTrashAndSnapshots: false })).toBe(false);
    expect(isOsJunkName(".Trash-1000", true, { includeTrashAndSnapshots: false })).toBe(false);
    expect(isOsJunkName(".zfs", true, { includeTrashAndSnapshots: false })).toBe(false);

    expect(isOsJunkName("@eaDir", true, { includeTrashAndSnapshots: false })).toBe(true);
    expect(isOsJunkName("__MACOSX", true, { includeTrashAndSnapshots: false })).toBe(true);
    expect(isOsJunkName(".AppleDouble", true, { includeTrashAndSnapshots: false })).toBe(true);
  });

  it("matches NFC/NFD-normalized custom rules consistently", () => {
    // Verify rule.match itself normalizes and checks kind.
    const iconRule = OS_JUNK_RULES.find((rule) => rule.id === "macos.icon-cr");
    expect(iconRule?.match("Icon\r", false)).toBe(true);
    expect(iconRule?.match("Icon\r", true)).toBe(false);

    const synoRule = OS_JUNK_RULES.find((rule) => rule.id === "nas.syno-ea-stream");
    expect(synoRule?.match("e\u0301@SynoEAStream", false)).toBe(true);
    expect(synoRule?.match("\u00e9@synoeastream", false)).toBe(true);
  });
});
