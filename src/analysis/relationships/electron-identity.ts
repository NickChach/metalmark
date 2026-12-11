import { escapeIdComponent } from "../../graph/source-identity.ts";

export type ChannelDirection = "invoke" | "send" | "event";

export function channelId(direction: ChannelDirection, name: string, testEvent: boolean) {
  return `ipc-channel:${testEvent ? "test:" : ""}${direction}:${escapeIdComponent(name)}`;
}

export function bridgeId(name: string) {
  return `ipc-bridge:${escapeIdComponent(name)}`;
}

function handlerId(file: string, direction: ChannelDirection, name: string, ordinal: number) {
  const base = `ipc-handler:${escapeIdComponent(file)}#${direction}:${escapeIdComponent(name)}`;
  return ordinal === 1 ? base : `${base}#${ordinal}`;
}

/** Keep registration identity available for MDX relocation without adding fields to public nodes. */
export function handlerIdentities() {
  const counts = new Map<string, number>();
  const registrations = new Map<string, { direction: ChannelDirection; name: string; ordinal: number }>();
  return {
    register(file: string, direction: ChannelDirection, name: string) {
      const key = handlerId(file, direction, name, 1);
      const ordinal = (counts.get(key) ?? 0) + 1;
      counts.set(key, ordinal);
      const id = handlerId(file, direction, name, ordinal);
      registrations.set(id, { direction, name, ordinal });
      return id;
    },
    relocate(id: string, file: string) {
      const registration = registrations.get(id);
      if (!registration) throw new Error(`Missing IPC registration for ${id}`);
      return handlerId(file, registration.direction, registration.name, registration.ordinal);
    },
  };
}
