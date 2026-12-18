export interface ResolvedShortcode {
  kind: "emoji" | "fa" | "logo";
  text: string;
  scale?: number;
}

const EMOJI_MAP: Record<string, string> = {
  smiley: "😃",
  smile: "😄",
  grinning: "😀",
  grin: "😁",
  joy: "😂",
  rofl: "🤣",
  blush: "😊",
  innocent: "😇",
  wink: "😉",
  relieved: "😌",
  heart_eyes: "😍",
  kissing_heart: "😘",
  yum: "😋",
  sunglasses: "😎",
  thinking: "🤔",
  neutral_face: "😐",
  expressionless: "😑",
  unamused: "😒",
  sweat_smile: "😅",
  sweat: "😓",
  pensive: "😔",
  confused: "😕",
  disappointed: "😞",
  worried: "😟",
  angry: "😠",
  rage: "😡",
  cry: "😢",
  sob: "😭",
  scream: "😱",
  flushed: "😳",
  sleeping: "😴",
  mask: "😷",
  nerd_face: "🤓",
  star: "⭐",
  star2: "🌟",
  sparkles: "✨",
  zap: "⚡",
  fire: "🔥",
  boom: "💥",
  heart: "❤️",
  broken_heart: "💔",
  blue_heart: "💙",
  green_heart: "💚",
  yellow_heart: "💛",
  purple_heart: "💜",
  "+1": "👍",
  "-1": "👎",
  thumbsup: "👍",
  thumbsdown: "👎",
  ok_hand: "👌",
  clap: "👏",
  wave: "👋",
  pray: "🙏",
  muscle: "💪",
  point_right: "👉",
  point_left: "👈",
  point_up: "☝️",
  point_down: "👇",
  eyes: "👀",
  brain: "🧠",
  rocket: "🚀",
  tada: "🎉",
  confetti_ball: "🎊",
  trophy: "🏆",
  medal: "🏅",
  crown: "👑",
  gem: "💎",
  100: "💯",
  bulb: "💡",
  memo: "📝",
  pencil: "📝",
  pencil2: "✏️",
  book: "📖",
  books: "📚",
  notebook: "📓",
  bookmark: "🔖",
  paperclip: "📎",
  pushpin: "📌",
  link: "🔗",
  mag: "🔍",
  mag_right: "🔎",
  microscope: "🔬",
  telescope: "🔭",
  test_tube: "🧪",
  dna: "🧬",
  atom_symbol: "⚛️",
  computer: "💻",
  keyboard: "⌨️",
  robot: "🤖",
  gear: "⚙️",
  wrench: "🔧",
  hammer: "🔨",
  bug: "🐛",
  lock: "🔒",
  unlock: "🔓",
  key: "🔑",
  bell: "🔔",
  loudspeaker: "📢",
  speech_balloon: "💬",
  thought_balloon: "💭",
  email: "📧",
  inbox_tray: "📥",
  outbox_tray: "📤",
  file_folder: "📁",
  open_file_folder: "📂",
  page_facing_up: "📄",
  clipboard: "📋",
  calendar: "📅",
  date: "📅",
  chart_with_upwards_trend: "📈",
  chart_with_downwards_trend: "📉",
  bar_chart: "📊",
  white_check_mark: "✅",
  check: "✅",
  heavy_check_mark: "✔️",
  x: "❌",
  cross_mark: "❌",
  warning: "⚠️",
  no_entry: "⛔",
  question: "❓",
  exclamation: "❗",
  information_source: "ℹ️",
  coffee: "☕",
  hourglass: "⌛",
  stopwatch: "⏱️",
  compass: "🧭",
  globe_with_meridians: "🌐",
  label: "🏷️",
  triangular_flag_on_post: "🚩",
  checkered_flag: "🏁",
};

const FA_ICON_MAP: Record<string, string> = {
  star: "★",
  "star-o": "☆",
  gear: "⚙",
  cog: "⚙",
  cogs: "⚙",
  check: "✓",
  "check-circle": "✔",
  times: "✕",
  close: "✕",
  heart: "♥",
  "heart-o": "♡",
  bookmark: "🔖",
  book: "📖",
  code: "</>",
  link: "🔗",
  warning: "⚠",
  "exclamation-triangle": "⚠",
  info: "ℹ",
  "info-circle": "ℹ",
  question: "?",
  "question-circle": "?",
  "lightbulb-o": "💡",
  search: "🔍",
  tag: "🏷",
  tags: "🏷",
  folder: "📁",
  file: "📄",
  "file-text": "📄",
  edit: "✎",
  pencil: "✎",
  trash: "🗑",
  home: "⌂",
  user: "👤",
  flag: "⚑",
  bolt: "⚡",
  fire: "🔥",
  plus: "+",
  minus: "−",
  "arrow-right": "→",
  "arrow-left": "←",
  "arrow-up": "↑",
  "arrow-down": "↓",
  "quote-left": "“",
  "quote-right": "”",
  github: "⌘",
};

export const EMOJI_SHORTCODE_REGEX = /:([a-z0-9_+-]+):/gi;

export function resolveShortcode(rawName: string): ResolvedShortcode | null {
  const name = rawName.toLowerCase();

  if (name in EMOJI_MAP) {
    return { kind: "emoji", text: EMOJI_MAP[name] };
  }

  if (name.startsWith("fa-")) {
    const iconName = name.slice(3);
    if (iconName in FA_ICON_MAP) {
      return { kind: "fa", text: FA_ICON_MAP[iconName] };
    }
  }

  const logoMatch = /^editormd-logo(?:-([2-5])x)?$/.exec(name);
  if (logoMatch) {
    const scale = logoMatch[1] ? Number(logoMatch[1]) : 1;
    return { kind: "logo", text: "Editor.md", scale };
  }

  return null;
}

const entityCache = new Map<string, string | null>();
let entityParser: DOMParser | null = null;

export function decodeHtmlEntity(entity: string): string | null {
  const cached = entityCache.get(entity);
  if (cached !== undefined) {
    return cached;
  }
  if (
    !/^&(?:#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});$/i.test(entity)
  ) {
    entityCache.set(entity, null);
    return null;
  }
  if (!entityParser && typeof DOMParser !== "undefined") {
    entityParser = new DOMParser();
  }
  const decoded = entityParser
    ? (entityParser.parseFromString(entity, "text/html").body.textContent ?? "")
    : "";
  const result = decoded && decoded !== entity ? decoded : null;
  entityCache.set(entity, result);
  return result;
}
