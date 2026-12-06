export interface MailboxMessage {
  seq: number;
  payload: unknown;
  meta?: Record<string, unknown>;
  created_at: string;
}

export interface MailboxPostResult {
  ok: true;
  channel: string;
  seq: number;
  created_at: string;
}

export interface MailboxReadOptions {
  since_seq?: number;
  limit?: number;
  consume?: boolean;
}

export interface MailboxReadResult {
  ok: true;
  channel: string;
  messages: MailboxMessage[];
  latest_seq: number;
  has_more: boolean;
}

export interface MailboxClearResult {
  ok: true;
  channel: string;
  cleared: number;
}

export interface MailboxChannelSummary {
  channel: string;
  message_count: number;
  latest_seq: number;
  dropped_count: number;
}

export interface MailboxStoreOptions {
  maxChannels?: number;
  maxMessagesPerChannel?: number;
}

interface ChannelBucket {
  messages: MailboxMessage[];
  nextSeq: number;
  dropped: number;
}

export const CHANNEL_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const DEFAULT_MAX_CHANNELS = 64;
const DEFAULT_MAX_MESSAGES_PER_CHANNEL = 100;

export class MailboxError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "MailboxError";
    this.code = code;
  }
}

export function validateChannelName(channel: string): string {
  if (
    typeof channel !== "string" ||
    channel === "." ||
    channel === ".." ||
    !CHANNEL_NAME_RE.test(channel)
  ) {
    throw new MailboxError(
      "invalid_channel",
      `Invalid mailbox channel '${String(channel)}': must match ^[A-Za-z0-9._-]{1,64}$`,
    );
  }
  return channel;
}

export class MailboxStore {
  readonly maxChannels: number;
  readonly maxMessagesPerChannel: number;
  private readonly buckets = new Map<string, ChannelBucket>();

  constructor(options: MailboxStoreOptions = {}) {
    this.maxChannels = options.maxChannels ?? DEFAULT_MAX_CHANNELS;
    this.maxMessagesPerChannel =
      options.maxMessagesPerChannel ?? DEFAULT_MAX_MESSAGES_PER_CHANNEL;
  }

  post(
    channel: string,
    payload: unknown,
    meta?: Record<string, unknown>,
  ): MailboxPostResult {
    validateChannelName(channel);
    let bucket = this.buckets.get(channel);
    if (!bucket) {
      if (this.buckets.size >= this.maxChannels) {
        throw new MailboxError(
          "channel_limit",
          `Mailbox channel limit (${this.maxChannels}) reached; clear or reuse an existing channel`,
        );
      }
      bucket = { messages: [], nextSeq: 0, dropped: 0 };
      this.buckets.set(channel, bucket);
    }

    bucket.nextSeq += 1;
    const msg: MailboxMessage = {
      seq: bucket.nextSeq,
      payload,
      ...(meta !== undefined ? { meta } : {}),
      created_at: new Date().toISOString(),
    };
    bucket.messages.push(msg);
    if (bucket.messages.length > this.maxMessagesPerChannel) {
      bucket.messages.shift();
      bucket.dropped += 1;
    }

    return {
      ok: true,
      channel,
      seq: msg.seq,
      created_at: msg.created_at,
    };
  }

  read(channel: string, options: MailboxReadOptions = {}): MailboxReadResult {
    validateChannelName(channel);
    const bucket = this.buckets.get(channel);
    if (!bucket) {
      return {
        ok: true,
        channel,
        messages: [],
        latest_seq: 0,
        has_more: false,
      };
    }

    const sinceSeq = options.since_seq ?? 0;
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const consume = options.consume ?? false;

    const matching = bucket.messages.filter((m) => m.seq > sinceSeq);
    const selected = matching.slice(0, limit);
    const hasMore = matching.length > selected.length;

    if (consume && selected.length > 0) {
      const consumedSeqs = new Set(selected.map((m) => m.seq));
      bucket.messages = bucket.messages.filter((m) => !consumedSeqs.has(m.seq));
    }

    return {
      ok: true,
      channel,
      messages: selected,
      latest_seq: bucket.nextSeq,
      has_more: hasMore,
    };
  }

  clear(channel: string): MailboxClearResult {
    validateChannelName(channel);
    const bucket = this.buckets.get(channel);
    if (!bucket) {
      return { ok: true, channel, cleared: 0 };
    }
    const cleared = bucket.messages.length;
    bucket.messages = [];
    return { ok: true, channel, cleared };
  }

  channels(): MailboxChannelSummary[] {
    const out: MailboxChannelSummary[] = [];
    for (const [channel, bucket] of this.buckets.entries()) {
      out.push({
        channel,
        message_count: bucket.messages.length,
        latest_seq: bucket.nextSeq,
        dropped_count: bucket.dropped,
      });
    }
    out.sort((a, b) => a.channel.localeCompare(b.channel));
    return out;
  }
}
