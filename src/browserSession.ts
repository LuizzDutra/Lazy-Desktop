export type Placement = [string, number, number, number[][]];

export function browserSession(
  initial: string | null,
  send: (placement: Placement | null) => void,
) {
  let start = initial;
  let latest = initial;
  let revision = 0;
  let last = "";
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function cancelExpiry() {
    clearTimeout(expiry);
    expiry = undefined;
  }

  function close() {
    if (!last) return;
    cancelExpiry();
    last = "";
    start = latest;
    send(null);
  }

  return {
    close,
    confirm(url: string) {
      latest = url;
    },
    open(url: string) {
      start = latest = url;
      revision++;
    },
    place(zoom: number, boxes: number[][]) {
      if (!start) return;
      if (boxes.length) {
        cancelExpiry();
      } else {
        if (!last || expiry !== undefined) return;
        expiry = setTimeout(close, 10 * 60_000);
      }
      const placement: Placement = [start, revision, zoom, boxes];
      const key = JSON.stringify(placement);
      if (last === key) return;
      last = key;
      send(placement);
    },
  };
}
