import type { JSX } from "react";
import type { DocLang } from "./DocFlagIcons";

const BUY_ME_A_COFFEE_URL = "https://buymeacoffee.com/lemingshen";
const AIFADIAN_URL =
  "https://afdian.com/a/jamesleming?utm_source=copylink&utm_medium=link";
const GITHUB_URL = "https://github.com/lemingshen/Prism-Notes";

interface SupportCopy {
  eyebrow: string;
  title: string;
  desc: string;
  bmcLabel: string;
  afdianLabel: string;
  starLabel: string;
}

const COPY: Record<DocLang, SupportCopy> = {
  en: {
    eyebrow: "OPEN SOURCE & FREE FOREVER",
    title: "Enjoying Prism Notes in your research?",
    desc: "Prism Notes is 100% open source, offline-first, and free with zero accounts or paywalls. If it saves you hours of paper reading and manuscript drafting, consider starring the repository or buying the author a coffee.",
    bmcLabel: "Buy Me a Coffee",
    afdianLabel: "Aifadian (爱发电)",
    starLabel: "Star on GitHub",
  },
  "en-GB": {
    eyebrow: "OPEN SOURCE & FREE FOREVER",
    title: "Enjoying Prism Notes in your research?",
    desc: "Prism Notes is 100% open source, offline-first, and free with zero accounts or paywalls. If it saves you hours of paper reading and manuscript drafting, consider starring the repository or buying the author a coffee.",
    bmcLabel: "Buy Me a Coffee",
    afdianLabel: "Aifadian (爱发电)",
    starLabel: "Star on GitHub",
  },
  "zh-CN": {
    eyebrow: "完全开源 · 永久免费",
    title: "Prism Notes 帮到了您的科研写作吗？",
    desc: "Prism Notes 100% 开源、本地离线优先，无账号无订阅墙。如果它为您的文献阅读与论文整理节省了宝贵时间，欢迎在 GitHub 点亮 Star 或请作者喝杯咖啡。",
    bmcLabel: "Buy Me a Coffee",
    afdianLabel: "爱发电赞助",
    starLabel: "GitHub 点赞 Star",
  },
  "zh-TW": {
    eyebrow: "完全開源 · 永久免費",
    title: "Prism Notes 幫到了您的研究寫作嗎？",
    desc: "Prism Notes 100% 開源、本機離線優先，無帳號亦無付費牆。如果它為您的文獻閱讀與論文撰寫省下寶貴時間，歡迎在 GitHub 點亮 Star 或請作者喝杯咖啡。",
    bmcLabel: "Buy Me a Coffee",
    afdianLabel: "愛發電贊助",
    starLabel: "GitHub 點亮 Star",
  },
  "ja-JP": {
    eyebrow: "オープンソース・完全無料",
    title: "研究ノート作成に役立っていますか？",
    desc: "Prism Notes は 100% オープンソース・完全オフライン対応でアカウント不要です。日々の論文読解や執筆の効率化に役立ったなら、GitHub の Star やコーヒーでの応援をぜひお願いします。",
    bmcLabel: "Buy Me a Coffee",
    afdianLabel: "Aifadian (愛発電)",
    starLabel: "GitHub で Star",
  },
  "ko-KR": {
    eyebrow: "오픈 소스 · 평생 무료",
    title: "연구 노트 작성에 도움이 되셨나요?",
    desc: "Prism Notes는 100% 오픈 소스이며 오프라인 우선으로 계정이나 유료 결제 없이 무료로 사용할 수 있습니다. 논문 읽기와 원고 작성에 도움이 되었다면 GitHub Star 또는 커피 한 잔으로 응원해 주세요.",
    bmcLabel: "Buy Me a Coffee",
    afdianLabel: "Aifadian (爱发电)",
    starLabel: "GitHub Star 누르기",
  },
};

function CoffeeIcon(): JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M17 8h1a4 4 0 0 1 0 8h-1" />
      <path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z" />
      <line x1="6" y1="2" x2="6" y2="4" />
      <line x1="10" y1="2" x2="10" y2="4" />
      <line x1="14" y1="2" x2="14" y2="4" />
    </svg>
  );
}

function BoltIcon(): JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </svg>
  );
}

function StarIcon(): JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  );
}

export function SupportCard({ lang = "en" }: { lang?: DocLang }): JSX.Element {
  const c = COPY[lang] ?? COPY.en;
  return (
    <div className="prism-support-card is-clean">
      <div className="prism-support-copy">
        <span className="prism-support-eyebrow">{c.eyebrow}</span>
        <h3 className="prism-support-title">{c.title}</h3>
        <p className="prism-support-desc">{c.desc}</p>
        <div className="prism-support-actions">
          <a
            className="prism-github-btn"
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
          >
            <StarIcon />
            <span>{c.starLabel}</span>
          </a>
          <a
            className="prism-bmc-btn"
            href={BUY_ME_A_COFFEE_URL}
            target="_blank"
            rel="noreferrer"
          >
            <CoffeeIcon />
            <span>{c.bmcLabel}</span>
          </a>
          <a
            className="prism-afdian-btn"
            href={AIFADIAN_URL}
            target="_blank"
            rel="noreferrer"
          >
            <BoltIcon />
            <span>{c.afdianLabel}</span>
          </a>
        </div>
      </div>
    </div>
  );
}
