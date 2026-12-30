import { EventEmitter } from "stream";
import net from "net";
export type EventPayload = {
    error?: {
        message: string;
    };
    key?: string;
    data?: any;
    eventName: string;
    operation?: "subscribe" | "renewal" | "unsubscribe";
    _clientId?: string;
    timestamp?: number;
};
export declare class SpinalCov extends EventEmitter {
    private static instance;
    private ipc;
    monitoredToSocketMap: Map<string, net.Socket[]>;
    private monitoredSubscriptions;
    private sockets;
    private renewalTimers;
    private readonly subscriberProcessId;
    private readonly covLifetime;
    private constructor();
    static getInstance(): SpinalCov;
    private _listenEventMessage;
    private _subscribeToList;
    private _unsubscribeFromList;
    private _subscribe;
    private _addSocketToMonitoredKey;
    private _unsubscribe;
    /** plus aucun organ ne suit ce point : ni renouvellement, ni réabonnement après une réinitialisation du client */
    private _forgetSubscription;
    /**
     * Organ déconnecté du service : retiré de tous ses points. Ceux qu'il était seul à suivre sont annulés
     * auprès des automates (au mieux : l'abonnement expire de toute façon avec sa durée de vie).
     */
    removeSocket(socket: net.Socket): Promise<void>;
    /**
     * Arrêt du service : annule tous les abonnements auprès des automates (sinon ils continuent de notifier
     * un programme arrêté jusqu'à leur expiration). Rend la main au bout de `timeoutMs` au plus : pm2 tue le
     * processus peu après son signal, et un automate muet ne doit pas retarder les autres.
     */
    cancelAll(timeoutMs?: number, concurrency?: number): Promise<{
        total: number;
        cancelled: number;
    }>;
    private _removeSocketFromMonitoredKey;
    private _listenClientReset;
    private _resubscribeToCovItems;
    /** Renouvelle l'abonnement à 80 % de sa durée de vie (sinon l'automate cesse de notifier) */
    private _scheduleRenewal;
    private _sendSubscribeRequestToBacnet;
    private _listenChangeEvent;
    private _sendEvent;
}
