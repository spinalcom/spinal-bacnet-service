import ipc from "node-ipc";
import { RequestScheduler } from "./requestScheduler";
import { IBacnetRequest, IBacnetResponse } from "../Interfaces/IBacnetRequest";
import { IValidValue } from "../Interfaces/IValidValue";
type NodeIpc = typeof ipc;
export declare function launchBacnetService(port?: number, serviceName?: string): Promise<boolean>;
/**
 * Arrêt propre du service hébergé par ce processus : abonnements COV annulés, puis port libéré.
 * Sans effet si ce processus n'héberge pas le service. Ne lève jamais d'erreur.
 */
export declare function stopBacnetService(timeoutMs?: number): Promise<{
    total: number;
    cancelled: number;
}>;
export declare function getRequestScheduler(): RequestScheduler;
/** Conservé pour compatibilité : exécution directe d'une requête, sans file. */
declare function handleBacnetRequest(data: IBacnetRequest): Promise<IBacnetResponse>;
export { handleBacnetRequest };
export declare function isValidValue(value: any): value is IValidValue;
export declare function isValidValueArray(arr: any): arr is IValidValue[];
export declare function sendBroadcast(ipc: NodeIpc, eventName: string, data?: any): void;
