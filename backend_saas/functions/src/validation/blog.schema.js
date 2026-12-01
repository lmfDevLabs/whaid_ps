const REQUIRED = {title: 200, slug: 160, excerpt: 1000, content: 180000, author: 200};
const OPTIONAL = {cover_image_url: 2048, avatar_author: 2048, role_author: 200,
  video_url: 2048, keyshot: 2000};
const KEYS = [...Object.keys(REQUIRED), ...Object.keys(OPTIONAL),
  "tags", "images", "published_at", "status"];

const validMediaUrl = (value, allowStorage = true) => {
  try {
    const url = new URL(value);
    return ["http:", "https:", ...(allowStorage ? ["gs:"] : [])]
        .includes(url.protocol) && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
};

export const parseBlogPayload = (input) => {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some((key) => !KEYS.includes(key))) return null;
  const data = {};
  for (const [key, max] of Object.entries(REQUIRED)) {
    if (typeof input[key] !== "string" || !input[key].trim() ||
        input[key].length > max) return null;
    // Preserve Markdown whitespace, including code blocks and hard line breaks.
    data[key] = key === "content" ? input[key] : input[key].trim();
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.slug)) return null;
  if (input.status !== undefined && input.status !== "published") return null;
  data.status = "published";
  for (const [key, max] of Object.entries(OPTIONAL)) {
    const value = input[key];
    if (value !== undefined && value !== null &&
        (typeof value !== "string" || value.length > max)) return null;
    data[key] = typeof value === "string" ? value.trim() || null : null;
    if (data[key] && ["cover_image_url", "avatar_author", "video_url"].includes(key) &&
        !validMediaUrl(data[key], key !== "video_url")) return null;
  }
  for (const [key, maxItems, maxLength] of [["tags", 30, 80], ["images", 30, 2048]]) {
    const values = input[key] === undefined ? [] : input[key];
    if (!Array.isArray(values) || values.length > maxItems ||
        values.some((value) => typeof value !== "string" ||
          !value.trim() || value.length > maxLength ||
          (key === "images" && !validMediaUrl(value.trim())))) return null;
    data[key] = [...new Set(values.map((value) => value.trim()))];
  }
  if (input.published_at !== undefined) {
    // Require an explicit timezone; reject invalid calendar dates as well.
    const date = input.published_at;
    if (typeof date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(date) ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString() !== date.replace(/Z$/, date.includes(".") ? "Z" : ".000Z")) return null;
    data.published_at = new Date(date);
  }
  return data;
};
