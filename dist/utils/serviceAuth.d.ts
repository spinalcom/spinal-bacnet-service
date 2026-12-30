export declare const AUTH_HELLO_EVENT = "bacnet_auth_hello";
export declare const AUTH_CHALLENGE_EVENT = "bacnet_auth_challenge";
export declare const AUTH_PROOF_EVENT = "bacnet_auth_proof";
export declare const AUTH_RESULT_EVENT = "bacnet_auth_result";
/** warn : tout est accepté, les programmes sans la clé sont signalés ; required : ils sont refusés ; off : aucun contrôle */
export type ServiceAuthMode = "off" | "warn" | "required";
export type AuthRole = "service" | "client";
/** `BACNET_SERVICE_AUTH`. Une valeur inconnue (faute de frappe) lève une erreur : elle ne doit pas désactiver le contrôle. */
export declare function authModeOf(value?: string | undefined): ServiceAuthMode;
export declare function defaultKeyFile(home?: string): string;
/** Lit la clé (relue à chaque connexion : la changer ne demande pas de recompiler ni de modifier les .env). */
export declare function loadServiceKey(env?: NodeJS.ProcessEnv, home?: string): string;
export declare function newNonce(): string;
export declare function isNonce(value: unknown): value is string;
export declare function proofOf(key: string, role: AuthRole, port: number, clientNonce: string, serverNonce: string): string;
export declare function isValidProof(received: unknown, expected: string): boolean;
type Send = (event: string, payload: any) => void;
/** Côté service : retient quelles connexions ont prouvé la clé. */
export declare class ServiceAuthenticator {
    readonly mode: ServiceAuthMode;
    private readonly _port;
    private readonly _loadKey;
    private _pending;
    private _authenticated;
    /** connexions ouvertes et déjà signalées -> nom annoncé */
    private _reported;
    constructor(mode: ServiceAuthMode, _port: number, _loadKey?: () => string);
    private _key;
    hello(socket: object, data: any, send: Send): void;
    proof(socket: object, data: any, send: Send): void;
    /** cette connexion peut-elle utiliser le service ? Un programme sans la clé est signalé une fois par connexion. */
    allows(socket: object, clientId?: unknown): boolean;
    private _report;
    forget(socket: object): void;
    /** pour la santé du service : programmes connectés qui n'ont pas prouvé la clé */
    status(): {
        mode: ServiceAuthMode;
        unauthenticated: string[];
    };
}
interface AuthClient {
    on(event: string, listener: (data: any) => void): unknown;
    off?(event: string, listener: (data: any) => void): unknown;
    emit(event: string, data?: unknown): unknown;
}
export interface AuthOptions {
    port: number;
    clientId: string;
    mode?: ServiceAuthMode;
    timeoutMs?: number;
    loadKey?: () => string;
    warn?: (message: string) => void;
}
/**
 * Côté organ, à faire dès la connexion. Rend true si les deux côtés ont prouvé la clé.
 * Lève une erreur si le service refuse l'accès, ou si ce côté exige la preuve (`required`) et ne l'obtient pas.
 */
export declare function authenticateToService(client: AuthClient, options: AuthOptions): Promise<boolean>;
export {};
