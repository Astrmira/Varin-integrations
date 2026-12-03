import { createHash, randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { parseVarinExtensionManifest, type JsonValue, type VarinEventReceiveRequest } from '@varin/extension-contract';
import { credentialNamespace, credentials, defineHostExtension, eventReceiver, type VarinHostServiceInvocationContext, type VarinToolEffectReport } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { connectionDocument, record, service, string, writeConnection } from '../../../shared/host.js';
import { messageParts, sendParts } from '../../../shared/message-delivery.js';
import { messagingTools } from '../../../shared/messaging-host.js';
import { beginQR, pollQR, WeChatClient, WeChatError, type Bot, type QR } from './ilink.js';
import { receiveWeChat } from './inbound.js';
import { openReply } from './reply.js';

const manifest = parseVarinExtensionManifest(source);
const pendingKey = 'wechat-pairing';
type Pairing = { id: string; qr: QR; displayName: string; status: 'wait' | 'scanned' | 'pin' };
const tokenIdentity = (bot: Bot) => createHash('sha256').update(bot.token).digest('hex');

async function nextPairing(call: VarinHostServiceInvocationContext): Promise<Pairing | null> {
  const entry = credentials(call.capabilities, pendingKey);
  if (!(await entry.inspect()).connected) return null;
  const value = await entry.resolve();
  return value.kind === 'api-key' ? JSON.parse(value.key) as Pairing : null;
}

async function pairingView(pairing: Pairing | null) {
  return pairing && { id: pairing.id, status: pairing.status, image: await QRCode.toDataURL(pairing.qr.content, { width: 256, margin: 3 }) };
}

async function client(call: VarinHostServiceInvocationContext, connectionId: string, accountId?: string) {
  const value = await credentials(call.capabilities, connectionId, accountId).resolve();
  if (value.kind !== 'api-key') throw new Error('Pair WeChat with this Host first.');
  return new WeChatClient(JSON.parse(value.key) as Bot);
}

export default defineHostExtension(context => {
  // iLink asks hosts to pause provider requests for an hour on -14. Native still owns watch status and the retry schedule.
  const expired = new Map<string, number>();
  const mutations = new Map<string, Promise<unknown>>();
  async function pairingMutation<T>(call: VarinHostServiceInvocationContext, change: () => Promise<T>) {
    const owner = await credentialNamespace(call.capabilities);
    const result = (mutations.get(owner) ?? Promise.resolve()).then(change);
    const settled = result.catch(() => {});
    mutations.set(owner, settled);
    try { return await result; }
    finally { if (mutations.get(owner) === settled) mutations.delete(owner); }
  }

  const tools = messagingTools(context, manifest, async (selected, target, parts, call, operationId, reads): Promise<VarinToolEffectReport> => {
    const linked = await client(call, selected.connectionId, selected.accountId);
    const selectedTarget = record(target);
    if (selectedTarget.peerId !== linked.bot.peerId) return { status: 'rejected', data: { delivery: 'wrong_wechat_account' } };
    const reply = openReply(selectedTarget.replyTicket, linked.bot);
    if (!reply) return { status: 'rejected', data: { delivery: 'wechat_reply_context_required',
      message: 'Send a new message from the paired WeChat account. The task and its results are still in Varin.' } };
    return sendParts(messageParts(parts, 4000, call.signal, reads), part => linked.prepare(part, call.signal),
      (item, index) => linked.send(item, reply, 'varin-' + createHash('sha256').update(`${operationId}:${index}`).digest('hex').slice(0, 32), call.signal), call.signal);
  });

  context.services.provide(service(manifest, 'connection'), {
    status: (_args, call) => tools.accounts(call),
    connections: (_args, call) => tools.connections(call),
    pairing: async (_args, call) => pairingView(await nextPairing(call)),
    begin: async ([raw], call) => {
      const displayName = string(raw, 'Connection name').trim();
      const qr = await beginQR(call.signal);
      const pairing: Pairing = { id: randomUUID(), qr, displayName, status: 'wait' };
      await pairingMutation(call, async () => { await credentials(call.capabilities, pendingKey).put(JSON.stringify(pairing)); });
      return pairingView(pairing);
    },
    poll: async ([raw], call): Promise<JsonValue> => {
      const args = record(raw);
      const pairing = await nextPairing(call);
      if (!pairing || pairing.id !== args.id) return { status: 'cancelled' };
      const pin = typeof args.pin === 'string' ? args.pin.trim() : undefined;
      if (pin && !/^\d+$/.test(pin)) throw new Error('Enter the digits shown in WeChat.');
      const step = await pollQR(pairing.qr, pin, call.signal);
      call.signal.throwIfAborted();
      return pairingMutation<JsonValue>(call, async () => {
        // Cancellation and successful binding commit under the same owner.
        const current = await nextPairing(call);
        if (!current || current.id !== pairing.id) return { status: 'cancelled' };
        const pending = credentials(call.capabilities, pendingKey);
        if (step.status === 'wait') return { status: current.status };
        if (step.status === 'expired' || step.status === 'already_bound') {
          await pending.remove();
          return { status: step.status };
        }
        if (step.status === 'confirmed') {
          const { bot } = step;
          const connectionId = 'bot:' + createHash('sha256').update(JSON.stringify([bot.botId, bot.peerId])).digest('hex');
          await writeConnection(await connectionDocument(context, call.capabilities), connectionId, { displayName: current.displayName });
          await credentials(call.capabilities, connectionId).put(JSON.stringify(bot));
          expired.delete(tokenIdentity(bot));
          await pending.remove();
          return { status: step.status };
        }
        const status = step.status === 'redirect' ? 'scanned' : step.status;
        const qr = step.status === 'redirect' ? { ...current.qr, baseUrl: step.baseUrl } : current.qr;
        if (status !== current.status || qr !== current.qr) await pending.put(JSON.stringify({ ...current, status, qr }));
        return { status };
      });
    },
    cancel: async ([id], call) => {
      await pairingMutation(call, async () => {
        if ((await nextPairing(call))?.id === id) await credentials(call.capabilities, pendingKey).remove();
      });
      return null;
    },
    disconnect: async ([raw], call) => {
      await credentials(call.capabilities, string(raw, 'Connection')).remove();
      return null;
    },
    receive: async ([raw], call) => {
      const request = raw as unknown as VarinEventReceiveRequest;
      const receiver = eventReceiver(call.capabilities);
      await receiver.assertActive();
      const linked = await client(call, request.connectionId, request.accountId);
      const identity = tokenIdentity(linked.bot);
      const cooldown = expired.get(identity);
      if (cooldown && cooldown > Date.now()) throw new Error('WeChat ended the bot session. Pair it again in Connections.');
      expired.delete(identity);
      await receiveWeChat(request.cursor, request.connectionId, linked, receiver, call.signal).catch(error => {
        if (error instanceof WeChatError && error.sessionExpired) expired.set(identity, Date.now() + 60 * 60 * 1000);
        throw error;
      });
      return null;
    },
  });
});
