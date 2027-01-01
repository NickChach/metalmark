import { escapeIdComponent } from "../../graph/source-identity.ts";
import type { ChannelDirection } from "./relationship-inputs.ts";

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

/** Keep registration identity available for relocation without adding fields to public nodes. */
export function handlerIdentities() {
  const counts = new Map<string, number>();
  const originalSites = new Map<string, Map<number, number>>();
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
    relocate(id: string, file: string, originalOffset?: number) {
      const registration = registrations.get(id);
      if (!registration) throw new Error(`Missing IPC registration for ${id}`);
      const { direction, name, ordinal } = registration;
      if (originalOffset === undefined) return handlerId(file, direction, name, ordinal);
      // Supplemental outputs have independent compiler ordinals. Number each
      // original registration once, in the order supplied by the source mapper.
      const key = handlerId(file, direction, name, 1);
      const sites = originalSites.get(key) ?? new Map<number, number>();
      originalSites.set(key, sites);
      const number = sites.get(originalOffset) ?? sites.size + 1;
      sites.set(originalOffset, number);
      return handlerId(file, direction, name, number);
    },
  };
}
