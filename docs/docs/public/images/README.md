# Prism Notes Documentation Media Slots

Drop optional real screenshots (`.png`, `.jpg`, `.webp`) or short demo videos (`.mp4`, `.webm`) into this directory (or `../videos/`) using the slot basenames below. `rspress.config.ts` scans them automatically at build time, and `<DocScreenshot>` / `<HomeShowcase>` automatically upgrades from the built-in interactive previews to your real captures (supporting optional `-dark` variants such as `hero-showcase-dark.png`).

| Slot Name                 | Used On                                                   |
| :------------------------ | :-------------------------------------------------------- |
| `hero-showcase`           | Homepage elevated hero preview                            |
| `tour-live-editor`        | Homepage Tour — Live Render Mode & KaTeX/Mermaid          |
| `tour-blocks-embeds`      | Homepage Tour — Notion Block Handles & Link Embeds        |
| `tour-template-gallery`   | Homepage Tour — Template Market Gallery & Studio          |
| `tour-standalone-outline` | Homepage Tour — Typora Standalone Window & Outline        |
| `tour-pdf-annotations`    | Homepage Tour — PDF Drag-and-Drop & Click-to-Jump         |
| `tour-export-sync`        | Homepage Tour — Markdown/HTML/PDF Export & Lossless Sync  |
| `tour-find-languages`     | Homepage Tour — Find & Replace + 6-Language Flag Switcher |
