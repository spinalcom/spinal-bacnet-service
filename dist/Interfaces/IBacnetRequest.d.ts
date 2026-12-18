import { COV_EVENTS_NAMES } from "../utils/constants";
import { ICovData } from "./ICovObj";
export interface IBacnetRequest {
    name: string;
    id: string;
    parameters: any[];
    _clientId?: string;
    timestamp?: number;
    /** protocole 2 : durée maximale d'exécution (ms), hors attente en file */
    timeoutMs?: number;
}
export interface IBacnetResponse {
    status: "success" | "error";
    data?: any;
    error?: string;
    /** protocole 2 : "timeout" | "cancelled" | "disconnected" quand la requête a été abandonnée */
    code?: string;
}
export interface IBacnetCovRequest {
    name: keyof typeof COV_EVENTS_NAMES;
    id: string;
    parameters?: ICovData;
}
