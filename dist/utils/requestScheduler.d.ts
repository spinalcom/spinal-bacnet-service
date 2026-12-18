import { RequestContext, ProgressInfo } from "./requestContext";
export type Lane = "control" | "write" | "read" | "bulk" | "discovery";
export interface ScheduledRequest {
    id: string;
    name: string;
    parameters: any[];
    /** durée maximale d'exécution demandée par l'organ (ms) */
    timeoutMs?: number;
}
export interface Subscriber {
    /** identifiant du client (socket) : sert à annuler ses requêtes à la déconnexion */
    clientKey: string;
    requestId: string;
    onProgress?: (info: ProgressInfo & {
        state: "queued" | "running";
        position?: number;
    }) => void;
    onDone: (result: {
        status: "success";
        data: any;
    } | {
        status: "error";
        error: string;
        code?: string;
    }) => void;
}
export interface SchedulerOptions {
    maxConcurrent?: number;
    maxBulk?: number;
    maxDiscovery?: number;
    queueTimeoutMs?: number;
    /** attente maximale en file des lectures lourdes (sérialisées par automate / routeur : l'attente peut être longue) */
    bulkQueueTimeoutMs?: number;
    heartbeatMs?: number;
    /** durée d'exécution maximale, même si la requête progresse encore */
    maxRunMs?: number;
    defaultTimeouts?: Partial<Record<Lane, number>>;
}
export declare function laneOf(name: string): Lane;
/** Clé de l'automate visé, déduite des paramètres (IDevice, IWriteRequest ou adresse). */
export declare function deviceKeyOf(parameters: any[]): string | null;
/**
 * Clé de sérialisation des lectures lourdes : l'automate, ou le routeur pour les automates MS/TP
 * (même IP, SADR différent) — un bus MS/TP est lent : deux inventaires en parallèle s'y gênent.
 */
export declare function bulkKeyOf(parameters: any[]): string | null;
export declare class RequestScheduler {
    private readonly execute;
    private readonly queues;
    private readonly running;
    private readonly bySubscriber;
    private readonly byCoalesceKey;
    private readonly options;
    private queueBeat;
    constructor(execute: (name: string, parameters: any[]) => Promise<any>, options?: SchedulerOptions);
    /** Ajoute une requête ; le résultat est rendu via subscriber.onDone. */
    submit(request: ScheduledRequest, subscriber: Subscriber, lane?: Lane): void;
    /** Annule la requête d'un client (message explicite ou expiration côté organ). */
    cancel(clientKey: string, requestId: string, reason?: RequestContext["reason"]): boolean;
    /** Annule toutes les requêtes d'un client déconnecté. */
    cancelClient(clientKey: string): number;
    stats(): {
        queued: {
            [k: string]: number;
        };
        running: {
            name: string;
            lane: Lane;
            device: string | null;
            subscribers: number;
            runningForMs: number;
            progress: ProgressInfo | undefined;
        }[];
    };
    private timeoutOf;
    private queueTimeoutOf;
    private detach;
    private abort;
    private countRunning;
    private canStart;
    private pump;
    /** Battement de cœur des requêtes en file : l'organ sait que le service est vivant et la requête attendue. */
    private syncQueueBeat;
    private expireQueued;
    private start;
    private emitProgress;
    private finish;
}
