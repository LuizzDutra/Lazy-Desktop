const paths = {
  resize: "M5 20L20 5M12 20l8-8M19 20l1-1",
  close: "M6 6l12 12M6 18L18 6",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
  unlock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0M12 14v3",
  stack: "M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4",
  note: "M4 3h16v12l-5 6H4zM15 21v-6h5M8 8h8M8 12h4",
  markdown: "M3 5h18v14H3zM6 15V9l3 3 3-3v6M17 9v6m-2-2 2 2 2-2",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2",
  terminal: "M4 6l6 6-6 6M12 18h8",
  web: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18",
  interaction: "M5 3l15 10-7 1-4 7z",
  hide: "M4 4h16v16H4zM8 16h8",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  copy: "M9 9h12v12H9zM15 6V3H3v12h3",
  edit: "M4 16L17 3l4 4-13 13-5 1zM14 6l4 4",
  trash: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  eye: "M2 12Q12-3 22 12 12 27 2 12M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  off: "M3 3l18 18M6 7Q3 9 2 12q6 9 14 6M10 5q7-1 12 7l-3 4",
  check: "M4 12l5 5L20 6",
  settings: "M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z",
  down: "M6 9l6 6 6-6",
  back: "M20 12H4l7-7M4 12l7 7",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  release: "M10 4H4v16h6m-1-8h12l-5-5m5 5-5 5",
  max: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
  restore: "M4 10h6V4m4 0v6h6m0 4h-6v6m-4 0v-6H4",
  grip: "M9 5h.1M15 5h.1M9 12h.1M15 12h.1M9 19h.1M15 19h.1",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "grip" ? 3 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
