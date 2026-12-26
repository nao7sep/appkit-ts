import type { CSSProperties } from "react";

export interface SplitPathResult {
  readonly head: string;
  readonly tail: string;
}

/**
 * Split a filesystem path into a truncatable `head` (ending with the last path
 * separator) and a preserved `tail` (final segment plus any trailing
 * separators). Bare names and root-only paths yield an empty `head`.
 */
export function splitPath(path: string): SplitPathResult {
  if (path.length === 0) return { head: "", tail: "" };

  let trimmedEnd = path.length;
  while (
    trimmedEnd > 0 &&
    (path[trimmedEnd - 1] === "/" || path[trimmedEnd - 1] === "\\")
  ) {
    trimmedEnd -= 1;
  }

  if (trimmedEnd === 0) {
    return { head: "", tail: path };
  }

  const lastSlash = path.lastIndexOf("/", trimmedEnd - 1);
  const lastBackslash = path.lastIndexOf("\\", trimmedEnd - 1);
  const splitAt = Math.max(lastSlash, lastBackslash);

  if (splitAt < 0) {
    return { head: "", tail: path };
  }

  return {
    head: path.slice(0, splitAt + 1),
    tail: path.slice(splitAt + 1),
  };
}

export interface ShortPathProps {
  readonly path: string;
  readonly className?: string;
  readonly title?: string;
  readonly style?: CSSProperties;
}

/**
 * Render a file path that truncates from the middle of its directory prefix
 * while preserving the final separator and segment (`dir…/file.ext` or
 * `C:\dir…\file.ext`) and keeping the full path in DOM text and `title` for
 * accessibility and clipboard selection. Sets an LTR base direction (`dir="ltr"`)
 * so path separators and the truncatable head/tail stay ordered predictably in
 * RTL layouts.
 */
export function ShortPath({ path, className, title, style }: ShortPathProps) {
  const { head, tail } = splitPath(path);
  const lastSep = head.length > 0 ? head[head.length - 1]! : "";
  const hasVisiblePrefixBeforeSep =
    head.length > 1 && (lastSep === "/" || lastSep === "\\");
  const displayHead = hasVisiblePrefixBeforeSep ? head.slice(0, -1) : head;
  const displayTail = hasVisiblePrefixBeforeSep ? `${lastSep}${tail}` : tail;

  return (
    <span
      dir="ltr"
      className={className}
      title={title ?? path}
      style={{
        display: "inline-flex",
        minWidth: 0,
        maxWidth: "100%",
        verticalAlign: "bottom",
        ...style,
      }}
    >
      {displayHead ? (
        <span
          style={{
            flex: "0 1 auto",
            minWidth: 0,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {displayHead}
        </span>
      ) : null}
      <span
        style={{
          flex: "0 0 auto",
          maxWidth: "100%",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {displayTail}
      </span>
    </span>
  );
}
