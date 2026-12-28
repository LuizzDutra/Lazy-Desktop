import { invoke } from "@tauri-apps/api/core";
import { useLayoutEffect, useReducer, useRef } from "react";

class Session {
  closed = false;
  error = "";
  base?: string;
  draft?: string;
  timer?: number;
  saving = false;
  reading = false;
  revision = 0;
  readError = "";
  versions: string[] = [];
  index = 0;

  edit(value: string) {
    clearTimeout(this.timer);
    const content = this.base?.includes("\r\n")
      ? value.replace(/\n/g, "\r\n")
      : value;
    this.draft = !this.saving && content === this.base ? undefined : content;
    if (this.draft === undefined) this.error = "";
    this.timer =
      this.draft === undefined
        ? undefined
        : window.setTimeout(() => {
            this.timer = undefined;
            void this.save();
          }, 500);
    this.refresh();
  }

  canMove(delta: number) {
    return (
      !this.saving &&
      this.draft === undefined &&
      this.versions[this.index + delta] !== undefined
    );
  }

  async save(delta = 0) {
    if (
      this.closed ||
      this.saving ||
      this.base === undefined ||
      (delta && !this.canMove(delta))
    )
      return;
    const content = delta ? this.versions[this.index + delta] : this.draft;
    if (content === undefined) return;
    this.error = "";
    this.saving = true;
    this.revision++;
    this.refresh();
    try {
      const conflict = await invoke<string | null>("markdown_save", {
        path: this.path,
        base: this.base,
        content,
      });
      if (this.closed) return;
      if (conflict !== null) {
        this.reset(conflict);
      } else {
        if (delta) this.index += delta;
        else {
          this.index++;
          this.versions.splice(this.index, Infinity, content);
        }
        this.readError = "";
        this.base = content;
        this.publish(content);
        if (this.draft === content) {
          this.draft = undefined;
          clearTimeout(this.timer);
          this.timer = undefined;
        }
      }
    } catch (error) {
      this.error = String(error);
    } finally {
      this.saving = false;
      if (!this.closed) this.refresh();
    }
    if (!this.error && this.timer === undefined && this.draft !== undefined)
      void this.save();
  }

  reset(content: string) {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.draft = undefined;
    this.error = "";
    this.readError = "";
    this.versions = [content];
    this.index = 0;
    this.base = content;
    this.publish(content);
  }

  constructor(
    readonly path: string,
    readonly refresh: () => void,
    readonly publish: (text: string) => void,
  ) {}

  async read() {
    if (this.reading || this.saving || this.closed) return;
    const revision = this.revision;
    this.reading = true;
    try {
      const content = await invoke<string>("markdown_read", {
        path: this.path,
      });
      if (this.closed || revision !== this.revision) return;
      if (content !== this.base) this.reset(content);
      else if (this.readError) this.readError = "";
      else return;
    } catch (error) {
      if (
        this.closed ||
        revision !== this.revision ||
        this.readError === String(error)
      )
        return;
      this.readError = String(error);
    } finally {
      this.reading = false;
    }
    this.refresh();
  }
}

export function useTrackedFile(
  path: string | undefined,
  text: string,
  onChange: (value: string) => void,
) {
  const current = useRef<Session | null>(null);
  const latest = useRef({ text, onChange });
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    latest.current = { text, onChange };
  });
  useLayoutEffect(() => {
    if (!path) return;
    const session = new Session(path, refresh, (value) => {
      if (latest.current.text !== value) latest.current.onChange(value);
    });
    current.current = session;
    void session.read();
    const poll = window.setInterval(() => void session.read(), 1000);
    return () => {
      clearInterval(poll);
      session.closed = true;
      clearTimeout(session.timer);
      current.current = null;
    };
  }, [path]);
  return path === current.current?.path ? current.current : null;
}
