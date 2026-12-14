import React from 'react';
import { UserAvatar } from './UserAvatar';

export interface TypingParticipantInfo {
  userId: string;
  username: string;
  fullName?: string;
  avatar?: string;
}

interface TypingDotsProps {
  size?: 'xs' | 'sm' | 'md';
  tone?: 'accent' | 'neutral' | 'lime';
  className?: string;
}

const DOT_SIZE_CLASS: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'w-1 h-1',
  sm: 'w-1.5 h-1.5',
  md: 'w-2 h-2',
};

const DOT_TONE_CLASS: Record<'accent' | 'neutral' | 'lime', string> = {
  accent: 'bg-[#22C55E]',
  neutral: 'bg-[#E4E4E7]',
  lime: 'bg-[#A3E635]',
};

export function TypingDots({
  size = 'sm',
  tone = 'accent',
  className = '',
}: TypingDotsProps) {
  const dotClass = `${DOT_SIZE_CLASS[size]} ${DOT_TONE_CLASS[tone]} rounded-full inline-block typing-dot`;
  const gapClass = size === 'md' ? 'gap-1.5' : 'gap-1';

  return (
    <span
      className={`inline-flex items-center ${gapClass} ${className}`}
      aria-hidden="true"
    >
      <span className={`${dotClass} typing-dot-1`} />
      <span className={`${dotClass} typing-dot-2`} />
      <span className={`${dotClass} typing-dot-3`} />
    </span>
  );
}

function getShortDisplayName(typer: TypingParticipantInfo): string {
  const full = typer.fullName?.trim();
  if (full) {
    return full.split(/\s+/)[0] || full;
  }
  return typer.username;
}

export function formatTypingLabel(
  typers: TypingParticipantInfo[],
  isGroup: boolean,
  options?: { includeVerb?: boolean }
): string {
  if (typers.length === 0) return '';
  const includeVerb = options?.includeVerb ?? true;

  if (!isGroup && typers.length === 1) {
    return includeVerb ? 'typing' : getShortDisplayName(typers[0]);
  }

  if (typers.length === 1) {
    const name = getShortDisplayName(typers[0]);
    return includeVerb ? `${name} is typing` : name;
  }

  if (typers.length === 2) {
    const first = getShortDisplayName(typers[0]);
    const second = getShortDisplayName(typers[1]);
    return includeVerb ? `${first} & ${second} are typing` : `${first} & ${second}`;
  }

  const first = getShortDisplayName(typers[0]);
  const othersCount = typers.length - 1;
  return includeVerb
    ? `${first} & ${othersCount} others typing`
    : `${first} & ${othersCount} others`;
}

interface ChatTypingBubbleProps {
  typers: TypingParticipantInfo[];
  isGroup?: boolean;
  compact?: boolean;
}

export function ChatTypingBubble({
  typers,
  isGroup = false,
  compact = false,
}: ChatTypingBubbleProps) {
  if (typers.length === 0) return null;

  const primary = typers[0];
  const secondary = typers.length > 1 ? typers[1] : null;
  const headerName = formatTypingLabel(typers, true, { includeVerb: false });
  const srLabel = formatTypingLabel(typers, true, { includeVerb: true });

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={srLabel}
      className={`typing-bubble-enter flex items-end gap-2.5 px-3 sm:px-5 w-full min-w-0 justify-start ${
        compact ? 'py-0.5' : 'py-1.5'
      }`}
    >
      {/* Avatar column — matches incoming MessageBubble alignment */}
      {isGroup ? (
        <div className="pt-1 shrink-0 flex items-center">
          {secondary ? (
            <div className="relative flex items-center -space-x-2.5">
              <div className="ring-2 ring-[#181818] rounded-full">
                <UserAvatar
                  src={primary.avatar || undefined}
                  name={primary.fullName || primary.username}
                  size="sm"
                />
              </div>
              <div className="ring-2 ring-[#181818] rounded-full">
                <UserAvatar
                  src={secondary.avatar || undefined}
                  name={secondary.fullName || secondary.username}
                  size="sm"
                />
              </div>
            </div>
          ) : (
            <UserAvatar
              src={primary.avatar || undefined}
              name={primary.fullName || primary.username}
              size="sm"
            />
          )}
        </div>
      ) : (
        <div className="pt-1 shrink-0">
          <UserAvatar
            src={primary.avatar || undefined}
            name={primary.fullName || primary.username}
            size="sm"
          />
        </div>
      )}

      <div className="min-w-0 flex flex-col items-start">
        {isGroup && (
          <div className="flex items-center gap-1.5 mb-1 px-1 max-w-full min-w-0">
            <span className="text-xs font-medium text-[#D4D4D8] truncate">
              {headerName}
            </span>
            <span className="text-[11px] text-[#22C55E] shrink-0">typing</span>
          </div>
        )}

        <div
          className="inline-flex items-center gap-2.5 px-4 py-3 rounded-2xl rounded-bl-md bg-[#202020] border border-[#303030] shadow-sm"
          title={srLabel}
        >
          <TypingDots size="md" tone="accent" />
          <span className="sr-only">{srLabel}</span>
        </div>
      </div>
    </div>
  );
}
