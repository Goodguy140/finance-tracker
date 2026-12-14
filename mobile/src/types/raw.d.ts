// Vite's `?raw` imports (used by tests only): the file's text.
declare module '*?raw' {
  const content: string;
  export default content;
}

// Vite's `import.meta.glob` (tests only), as used with `?raw`: each matching file's text by path.
interface ImportMeta {
  glob(pattern: string | string[], options: { query: '?raw'; import: 'default'; eager: true }): Record<string, string>;
}
