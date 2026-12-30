// Mirrors PREVIEW_TYPES in backend/app/fileops.py. The server enforces the real whitelist.
const KINDS = {
  image: "jpg jpeg png gif webp avif bmp",
  pdf: "pdf",
  video: "mp4 m4v webm mov",
  audio: "mp3 wav flac m4a ogg opus",
  text: "txt md csv tsv json log yaml yml toml ini conf py js jsx ts tsx css sh sql rs go java c h cpp rb php",
};
const BY_EXT = Object.fromEntries(
  Object.entries(KINDS).flatMap(([kind, list]) => list.split(" ").map((ext) => [ext, kind]))
);

export function previewKind(name) {
  const i = name.lastIndexOf(".");
  return i > 0 ? BY_EXT[name.slice(i + 1).toLowerCase()] || null : null;
}
