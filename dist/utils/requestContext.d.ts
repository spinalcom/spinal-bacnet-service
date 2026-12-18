export interface ProgressInfo {
    /** étape courante, ex. "objectList", "objectDetail" */
    stage: string;
    done?: number;
    total?: number;
    message?: string;
    /** pas en échec : signalé à l'organ, mais ne repousse pas l'échéance de la requête */
    failed?: boolean;
}
export interface RequestContext {
    id: string;
    name: string;
    /** timestamp (ms) au-delà duquel la requête est abandonnée */
    deadline: number;
    cancelled: boolean;
    reason?: "cancelled" | "timeout" | "disconnected";
    progress?: (info: ProgressInfo) => void;
}
export declare class RequestCancelledError extends Error {
    readonly reason: RequestContext["reason"];
    constructor(message: string, reason?: RequestContext["reason"]);
}
export declare function runWithRequestContext<T>(context: RequestContext, fn: () => Promise<T>): Promise<T>;
export declare function currentRequest(): RequestContext | undefined;
/** Lève RequestCancelledError si la requête courante a été annulée ou a dépassé son échéance. */
export declare function throwIfCancelled(): void;
export declare function reportProgress(info: ProgressInfo): void;
