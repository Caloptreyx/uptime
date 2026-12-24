import { Mail, Megaphone, Webhook } from "lucide-react";

const KINDS: Record<string, { label: string; logo?: string; icon?: typeof Mail }> = {
  slack: { label: "Slack", logo: "/icons/slack.svg" },
  discord: { label: "Discord", logo: "/icons/discord.svg" },
  telegram: { label: "Telegram", logo: "/icons/telegram.svg" },
  google_chat: { label: "Google Chat", logo: "/icons/google-chat.svg" },
  ntfy: { label: "ntfy", logo: "/icons/ntfy.svg" },
  smtp: { label: "Email", icon: Mail },
  webhook: { label: "Webhook", icon: Webhook },
  apprise: { label: "Apprise", icon: Megaphone },
};

/** Name and mark of a notification channel's kind. */
export function channelKind(type: string) {
  return KINDS[type] ?? { label: type, icon: Webhook };
}

/** The product's own logo, or a plain icon for generic kinds. */
export function ChannelIcon({ type, size = 20 }: { type: string; size?: number }) {
  const kind = channelKind(type);
  if (kind.logo) return <img src={kind.logo} alt="" width={size} height={size} className="shrink-0" />;
  const Icon = kind.icon ?? Webhook;
  return <Icon width={size} height={size} className="shrink-0" aria-hidden="true" />;
}
