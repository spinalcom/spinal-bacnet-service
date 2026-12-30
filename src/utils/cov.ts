import bacnet from "bacstack";
import BacnetUtilities from "./BacnetUtilities";
import { ICovSubscribeReq, IObjectId } from "../Interfaces";
import { BACNET_COV_EVENT_NAME, CLIENT_RESET_EVENT, COV_EVENTS_NAMES } from "./constants";
import { EventEmitter } from "stream";
import net from "net";
import { printDebugLog } from "./debug_logs";

export type EventPayload = {
	error?: { message: string };
	key?: string;
	data?: any;
	eventName: string;
	operation?: "subscribe" | "renewal" | "unsubscribe";
	_clientId?: string;
	timestamp?: number;
};

export class SpinalCov extends EventEmitter {
	private static instance: SpinalCov;
	private ipc: any;
	monitoredToSocketMap: Map<string, net.Socket[]> = new Map();
	private monitoredSubscriptions: Map<string, ICovSubscribeReq> = new Map();
	private sockets: Set<net.Socket> = new Set(); // Set : l'ancien tableau grossissait à chaque message reçu
	private renewalTimers: Map<string, NodeJS.Timeout> = new Map();
	// Identifiant de processus abonné : DOIT être un entier non signé (la chaîne envoyée auparavant était encodée 0)
	private readonly subscriberProcessId = (process.pid * 7919 + Date.now()) % 0xfffffff;
	// Durée de vie des abonnements (s). 0 = illimité (déconseillé : refusé par certains automates, perdu au redémarrage)
	private readonly covLifetime = Math.max(0, Number(process.env.BACNET_COV_LIFETIME ?? 300) || 0);

	private constructor() {
		super();
		this._listenEventMessage();
		this._listenClientReset();
	}

	public static getInstance(): SpinalCov {
		if (!this.instance) {
			this.instance = new SpinalCov();
		}
		return this.instance;
	}

	private _listenEventMessage() {
		this.on("message", async ({ data, ipc, socket }) => {
			if (!this.ipc) this.ipc = ipc;

			this.sockets.add(socket); // Store the socket for later use

			switch (data.eventName) {
				case COV_EVENTS_NAMES.subscribe:
					await this._subscribeToList(data.data, socket);
					break;

				case COV_EVENTS_NAMES.unsubscribe:
					await this._unsubscribeFromList(data.data, socket);
					break;

				// case COV_EVENTS_NAMES.subscribed:
				//     printDebugLog("[COV] - Subscribed to", result.key);
				//     break;

				// case COV_EVENTS_NAMES.error:
				//     console.error(`[COV] - Failed  due to", "${result.error?.message}"`);
				//     break;

				// case COV_EVENTS_NAMES.changed:
				//     printDebugLog("[COV] - Change detected for", result.key, "with data:", result.data);
				//     break;
			}
		});
	}

	private async _subscribeToList(data: any, socket?: net.Socket) {
		for (const d of data) {
			await this._subscribe(d, socket);
		}
	}

	private async _unsubscribeFromList(data: any, socket?: net.Socket) {
		for (const d of data) {
			await this._unsubscribe(d, socket);
		}
	}

	private async _subscribe(data: ICovSubscribeReq, socket?: net.Socket) {
		const client = BacnetUtilities.getClient();
		this._listenChangeEvent(client);

		const key = `${data.ip}_${data.object.type}_${data.object.instance}`;
		this._addSocketToMonitoredKey(key, socket); // add the socket to the monitored key map so that we can send events to it later
		this.monitoredSubscriptions.set(key, data);

		return this._sendSubscribeRequestToBacnet(client, data.ip, data.object)
			.then(() => {
				this._scheduleRenewal(key);
				this._sendEvent({ key, eventName: COV_EVENTS_NAMES.subscribed, operation: "subscribe" }, socket); // Notify the client that subscription was successful
			})
			.catch((error) => {
				// If subscription fails, prevent the socket from receiving further events
				this._sendEvent({ key, eventName: COV_EVENTS_NAMES.error, operation: "subscribe", error: { message: (error as Error).message } }, socket);
			});
	}

	private _addSocketToMonitoredKey(key: string, socket?: net.Socket) {
		if (!this.monitoredToSocketMap.has(key)) {
			this.monitoredToSocketMap.set(key, []);
		}

		// un organ qui se réabonne (redémarrage de la supervision) n'est enregistré qu'une fois : sinon notifications en double
		const sockets = this.monitoredToSocketMap.get(key)!;
		if (socket && !sockets.includes(socket)) sockets.push(socket);
	}

	private async _unsubscribe(data: ICovSubscribeReq, socket?: net.Socket) {
		const key = `${data.ip}_${data.object.type}_${data.object.instance}`;
		this._removeSocketFromMonitoredKey(key, socket);

		// d'autres organs suivent encore ce point : l'abonnement auprès de l'automate reste (et son renouvellement)
		if (this.monitoredToSocketMap.has(key)) {
			this._sendEvent({ key, eventName: COV_EVENTS_NAMES.unsubscribed, operation: "unsubscribe" }, socket);
			return;
		}
		this._forgetSubscription(key);

		return this._sendSubscribeRequestToBacnet(BacnetUtilities.getClient(), data.ip, data.object, true)
			.then(() => {
				this._sendEvent({ key, eventName: COV_EVENTS_NAMES.unsubscribed, operation: "unsubscribe" }, socket);
			})
			.catch((error) => {
				this._sendEvent({ key, eventName: COV_EVENTS_NAMES.error, operation: "unsubscribe", error: { message: (error as Error).message } }, socket);
			});
	}

	/** plus aucun organ ne suit ce point : ni renouvellement, ni réabonnement après une réinitialisation du client */
	private _forgetSubscription(key: string) {
		this.monitoredSubscriptions.delete(key);
		const t = this.renewalTimers.get(key);
		if (t) clearTimeout(t);
		this.renewalTimers.delete(key);
	}

	/**
	 * Organ déconnecté du service : retiré de tous ses points. Ceux qu'il était seul à suivre sont annulés
	 * auprès des automates (au mieux : l'abonnement expire de toute façon avec sa durée de vie).
	 */
	public async removeSocket(socket: net.Socket): Promise<void> {
		this.sockets.delete(socket);
		const orphans: string[] = [];
		for (const [key, sockets] of Array.from(this.monitoredToSocketMap.entries())) {
			if (!sockets.includes(socket)) continue;
			this._removeSocketFromMonitoredKey(key, socket);
			if (!this.monitoredToSocketMap.has(key)) orphans.push(key);
		}
		for (const key of orphans) {
			const subscription = this.monitoredSubscriptions.get(key);
			this._forgetSubscription(key);
			if (!subscription) continue;
			try {
				await this._sendSubscribeRequestToBacnet(BacnetUtilities.getClient(), subscription.ip, subscription.object, true);
			} catch (error) {
				printDebugLog(`[COV] - unable to cancel ${key} after client disconnection`, (error as Error).message);
			}
		}
	}

	/**
	 * Arrêt du service : annule tous les abonnements auprès des automates (sinon ils continuent de notifier
	 * un programme arrêté jusqu'à leur expiration). Rend la main au bout de `timeoutMs` au plus : pm2 tue le
	 * processus peu après son signal, et un automate muet ne doit pas retarder les autres.
	 */
	public async cancelAll(timeoutMs: number = 1000, concurrency: number = 32): Promise<{ total: number; cancelled: number }> {
		const pending = Array.from(this.monitoredSubscriptions.entries());
		const total = pending.length;
		if (total === 0) return { total, cancelled: 0 };
		for (const [key] of pending) this._forgetSubscription(key);
		this.monitoredToSocketMap.clear();

		let cancelled = 0;
		let expired = false;
		const worker = async () => {
			while (pending.length > 0 && !expired) {
				const [key, subscription] = pending.shift()!;
				try {
					await this._sendSubscribeRequestToBacnet(BacnetUtilities.getClient(), subscription.ip, subscription.object, true);
					cancelled++;
				} catch (error) {
					printDebugLog(`[COV] - unable to cancel ${key} at shutdown`, (error as Error).message);
				}
			}
		};
		let timer: NodeJS.Timeout | undefined;
		const deadline = new Promise<void>((resolve) => {
			timer = setTimeout(() => {
				expired = true;
				resolve();
			}, timeoutMs);
		});
		await Promise.race([Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker)), deadline]);
		if (timer) clearTimeout(timer);
		return { total, cancelled };
	}

	private _removeSocketFromMonitoredKey(key: string, socket?: net.Socket) {
		const sockets = this.monitoredToSocketMap.get(key);
		if (!sockets || sockets.length === 0) return;

		if (!socket) {
			this.monitoredToSocketMap.delete(key);
			return;
		}

		const filtered = sockets.filter((s) => s !== socket);
		if (filtered.length === 0) this.monitoredToSocketMap.delete(key);
		else this.monitoredToSocketMap.set(key, filtered);
	}

	private _listenClientReset() {
		BacnetUtilities.on(CLIENT_RESET_EVENT, async () => {
			await this._resubscribeToCovItems();
		});
	}

	private async _resubscribeToCovItems() {
		const subscriptions = Array.from(this.monitoredSubscriptions.entries());
		if (subscriptions.length === 0) return;

		const client = BacnetUtilities.getClient();
		this._listenChangeEvent(client);

		for (const [key, subscription] of subscriptions) {
			this._sendEvent({ key, eventName: COV_EVENTS_NAMES.renewalStart, operation: "renewal" });
			try {
				await this._sendSubscribeRequestToBacnet(client, subscription.ip, subscription.object);
				this._sendEvent({ key, eventName: COV_EVENTS_NAMES.subscribed, operation: "renewal" });
			} catch (error) {
				this._sendEvent({ key, eventName: COV_EVENTS_NAMES.error, operation: "renewal", error: { message: (error as Error).message } });
			}
		}
	}

	/** Renouvelle l'abonnement à 80 % de sa durée de vie (sinon l'automate cesse de notifier) */
	private _scheduleRenewal(key: string) {
		if (!this.covLifetime) return;
		const previous = this.renewalTimers.get(key);
		if (previous) clearTimeout(previous);
		const timer = setTimeout(async () => {
			const subscription = this.monitoredSubscriptions.get(key);
			if (!subscription || !this.monitoredToSocketMap.has(key)) return;
			this._sendEvent({ key, eventName: COV_EVENTS_NAMES.renewalStart, operation: "renewal" });
			try {
				await this._sendSubscribeRequestToBacnet(BacnetUtilities.getClient(), subscription.ip, subscription.object);
				this._sendEvent({ key, eventName: COV_EVENTS_NAMES.subscribed, operation: "renewal" });
			} catch (error) {
				this._sendEvent({ key, eventName: COV_EVENTS_NAMES.error, operation: "renewal", error: { message: (error as Error).message } });
			}
			this._scheduleRenewal(key);
		}, this.covLifetime * 800);
		timer.unref?.();
		this.renewalTimers.set(key, timer);
	}

	private _sendSubscribeRequestToBacnet(client: bacnet, ip: string, object: IObjectId, cancel = false) {
		return new Promise((resolve, reject) => {
			try {
				const subscribe_id = `${ip}_${object.type}_${object.instance}`;

				client.subscribeCOV(ip, object, this.subscriberProcessId, cancel, false, cancel ? 0 : this.covLifetime, (err: Error, value: any) => {
					if (err) return reject(err);
					resolve(subscribe_id);
				});
			} catch (error) {
				return reject(error);
			}
		});
	}

	private _listenChangeEvent(client: bacnet) {
		if (client.listenerCount("covNotifyUnconfirmed") > 0) return; // already listening

		// La clé d'abonnement est "<ip>_<type>_<instance>" : il faut la reconstruire depuis l'objet notifié.
		// Auparavant la clé était l'IP seule, qui ne correspond à aucune entrée de monitoredToSocketMap :
		// les changements COV n'étaient jamais transmis à l'organ.
		const forward = (data: any) => {
			const object = data?.request?.monitoredObjectId;
			if (!object) return;
			const key = `${data.address}_${object.type}_${object.instance}`;
			this._sendEvent({ key, eventName: COV_EVENTS_NAMES.changed, data });
		};

		client.on("covNotifyUnconfirmed", forward);

		// notifications confirmées : acquitter, sinon l'automate les ré-émet puis abandonne
		client.on("covNotify", (data: any) => {
			try {
				client.simpleAckResponse({ address: data.address }, bacnet.enum.ConfirmedServiceChoice.CONFIRMED_COV_NOTIFICATION, data.invokeId);
			} catch (error) {
				printDebugLog("[COV] - unable to acknowledge confirmed notification", (error as Error).message);
			}
			forward(data);
		});
	}

	private _sendEvent(data: EventPayload, socket?: net.Socket) {
		// process.send(data);
		// eventEmitter.emit("message", data);
		const socketsToSend = socket ? [socket] : this.monitoredToSocketMap.get(data.key || "") || [];

		for (const socket of socketsToSend) {
			printDebugLog(`[COV] - ${data.key} changed - sending event to ${socket["socketId"]}`);
			this.ipc.server.emit(socket, BACNET_COV_EVENT_NAME, data);
		}
	}
}
