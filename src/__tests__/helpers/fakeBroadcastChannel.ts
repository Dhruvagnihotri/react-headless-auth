/**
 * In-memory BroadcastChannel for tests. Delivery semantics match the real
 * thing where it matters here: messages go to every OTHER open channel with
 * the same name (never back to the sender), asynchronously, and a closed
 * channel neither sends nor receives.
 */
export class FakeBroadcastChannel extends EventTarget {
  static instances: FakeBroadcastChannel[] = [];
  static sent: Array<{ name: string; data: any }> = [];

  readonly name: string;
  closed = false;

  constructor(name: string) {
    super();
    this.name = name;
    FakeBroadcastChannel.instances.push(this);
  }

  postMessage(data: any) {
    if (this.closed) throw new Error('InvalidStateError: channel closed');
    FakeBroadcastChannel.sent.push({ name: this.name, data });
    const targets = FakeBroadcastChannel.instances.filter((c) => c !== this && !c.closed && c.name === this.name);
    queueMicrotask(() => {
      for (const target of targets) {
        if (target.closed) continue;
        const event = Object.assign(new Event('message'), { data: structuredClone(data) });
        target.dispatchEvent(event);
      }
    });
  }

  close() {
    this.closed = true;
  }

  /** Post from "another browsing context" (e.g. the popup). */
  static broadcast(name: string, data: any) {
    const sender = new FakeBroadcastChannel(name);
    sender.postMessage(data);
    sender.close();
  }

  static openCount(name?: string) {
    return FakeBroadcastChannel.instances.filter((c) => !c.closed && (!name || c.name === name)).length;
  }

  static reset() {
    FakeBroadcastChannel.instances = [];
    FakeBroadcastChannel.sent = [];
  }
}

export function installFakeBroadcastChannel() {
  FakeBroadcastChannel.reset();
  (globalThis as any).BroadcastChannel = FakeBroadcastChannel;
}
