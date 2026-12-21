// A connection between a client and the relay, as the net code sees it: two lanes, one reliable and ordered, one
// unreliable (packets may be lost, duplicated or reordered; nothing above this interface may assume otherwise,
// whatever the implementation actually does: WebSocket carries both lanes in order, WebRTC data channels will not).
export type Lane = 'reliable' | 'unreliable';
export type TransportState = 'connecting' | 'open' | 'closed';

export interface Transport {
  readonly state: TransportState;
  send(lane: Lane, data: Uint8Array): void;
  close(reason?: string): void;
  onOpen: (() => void) | null;
  onMessage: ((data: Uint8Array) => void) | null;
  onClose: ((reason: string) => void) | null;
}
