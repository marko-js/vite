import { CompileError } from "@marko/compiler/core";

import { normalizePath } from "./normalize-path";

/**
 * Rebuilds a `@marko/compiler/core` error in the shape Rollup, Rolldown and
 * Vite print against `id`: they add `id:line:column` and `frame` around a
 * plain `message`, and Vite's SSR module runner keeps only enumerable fields.
 */
export function toBundlerError(err: unknown, id: string): unknown {
  if (!(err instanceof CompileError)) return err;
  const { name, message, loc, frame } = err;

  // The compiler resolves `loc.file` with the platform separator; ids use `/`.
  if (!loc || normalizePath(loc.file) !== normalizePath(id)) {
    // Rolldown reports every transform error against `id`, so an error in a
    // template this one analyzed is told in its message, which names the
    // file, with that file's frame.
    return rebuild(name, frame ? `${message}\n${frame}` : message);
  }

  const error = rebuild(name, message);
  error.loc = { file: id, line: loc.line, column: loc.column };
  error.frame = frame;
  return error;
}

function rebuild(name: string, message: string) {
  const error = new Error(message) as Error & {
    loc?: { file: string; line: number; column: number };
    frame?: string;
  };
  error.name = name;
  // Bundlers print `stack` after the message and frame; this compile-time
  // error has no useful trace, and Rolldown strips exactly this prefix.
  error.stack = `${name}: ${message}`;
  return error;
}
