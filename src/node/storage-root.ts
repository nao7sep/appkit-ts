import { chmodSync, mkdirSync, statSync } from "node:fs";
import { chmod, mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const ENV_VAR_PATTERN =
  /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%/g;

export class StorageRootVariableError extends Error {
  override readonly name = "StorageRootVariableError";

  constructor(
    readonly rawPath: string,
    readonly variableName: string,
    readonly reason: "unset" | "empty",
  ) {
    super(
      reason === "empty"
        ? `Path "${rawPath}" references empty environment variable "${variableName}".`
        : `Path "${rawPath}" references unset environment variable "${variableName}".`,
    );
  }
}

/**
 * Expand `${VAR}`, `$VAR`, and `%VAR%` environment references in a single pass
 * so `$` or `%` characters inside expanded values are never re-expanded.
 * Throws `StorageRootVariableError` if a referenced variable is unset or empty
 * so an undefined or empty override like `$MISSING/sub` or `${EMPTY}photos` can
 * never silently collapse to `/sub` or `~/photos`.
 */
export function expandEnvReferences(
  value: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return value.replace(
    ENV_VAR_PATTERN,
    (_match, braced: string | undefined, dollar: string | undefined, percent: string | undefined) => {
      const name = braced ?? dollar ?? percent!;
      const resolved = env[name];
      if (resolved === undefined) {
        throw new StorageRootVariableError(value, name, "unset");
      }
      if (resolved.trim() === "") {
        throw new StorageRootVariableError(value, name, "empty");
      }
      return resolved;
    },
  );
}

/**
 * Expand environment variables and a leading `~` against `homeDirectory`
 * (defaulting to `os.homedir()`), then resolve relative paths against
 * `homeDirectory`.
 */
export function resolvePathFromHome(
  rawValue: string,
  homeDirectory: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  let value = expandEnvReferences(rawValue.trim(), env).trim();
  if (value.length === 0) {
    throw new Error(`Path "${rawValue}" expands to an empty value.`);
  }
  if (value === "~") {
    value = homeDirectory;
  } else if (value.startsWith("~/") || value.startsWith("~\\")) {
    value = join(homeDirectory, value.slice(2));
  }
  return resolve(homeDirectory, value);
}

export interface ResolveStorageRootOptions {
  /** Short lowercase app slug used for `~/.<appName>` and default env var `<APP>_DATA_DIR`. */
  readonly appName: string;
  /** Override environment variable name. Defaults to `<APPNAME>_DATA_DIR`. */
  readonly envVar?: string;
  /** Explicit raw override value (if omitted, reads `env[envVar]`). */
  readonly rawOverride?: string;
  /** Home directory override (defaults to `os.homedir()`). */
  readonly homeDirectory?: string;
  /** Environment dictionary override (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
}

export function defaultDataDirEnvVar(appName: string): string {
  return `${appName.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_DATA_DIR`;
}

/**
 * Resolve an application's storage root directory from `<APP>_DATA_DIR` (or an
 * explicit override), falling back to `~/.<appName>`.
 */
export function resolveStorageRoot(options: ResolveStorageRootOptions): string {
  const {
    appName,
    envVar = defaultDataDirEnvVar(appName),
    homeDirectory = homedir(),
    env = process.env,
  } = options;

  const rawOverride =
    options.rawOverride !== undefined ? options.rawOverride : env[envVar];
  const trimmed = rawOverride?.trim() ?? "";

  if (trimmed.length === 0) {
    return join(homeDirectory, `.${appName}`);
  }

  try {
    return resolvePathFromHome(trimmed, homeDirectory, env);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${envVar} is set to "${rawOverride}" but could not be resolved: ${reason} ` +
        `Set it to a usable directory, or unset it to use ~/.${appName}.`,
      { cause: error },
    );
  }
}

export interface StorageRootEnsureResult {
  readonly path: string;
  readonly permissionWarning: string | null;
}

/**
 * Create the storage root directory with `0o700` permissions and tighten
 * group/other bits on POSIX if the existing directory is overly permissive.
 */
export async function ensureStorageRoot(
  directory: string,
): Promise<StorageRootEnsureResult> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let permissionWarning: string | null = null;

  if (process.platform !== "win32") {
    const info = await stat(directory);
    if ((info.mode & 0o077) !== 0) {
      try {
        await chmod(directory, 0o700);
        const secured = await stat(directory);
        if ((secured.mode & 0o077) !== 0) {
          permissionWarning =
            "The file system did not make the storage root owner-only (0o700).";
        }
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        permissionWarning = `The storage root could not be made owner-only: ${reason}`;
      }
    }
  }

  return { path: directory, permissionWarning };
}

/**
 * Synchronous counterpart to `ensureStorageRoot` for early startup paths.
 */
export function ensureStorageRootSync(
  directory: string,
): StorageRootEnsureResult {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let permissionWarning: string | null = null;

  if (process.platform !== "win32") {
    const info = statSync(directory);
    if ((info.mode & 0o077) !== 0) {
      try {
        chmodSync(directory, 0o700);
        const secured = statSync(directory);
        if ((secured.mode & 0o077) !== 0) {
          permissionWarning =
            "The file system did not make the storage root owner-only (0o700).";
        }
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        permissionWarning = `The storage root could not be made owner-only: ${reason}`;
      }
    }
  }

  return { path: directory, permissionWarning };
}
