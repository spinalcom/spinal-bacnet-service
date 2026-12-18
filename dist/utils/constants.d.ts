export declare const CLIENT_RESET_EVENT = "clientReset";
export declare const SERVICE_NAME = "spinal_bacnet_service_global";
export declare const DEFAULT_PORT = 47810;
export declare const IPC_RETRY_INTERVAL = 1500;
export declare const MESSAGE_EVENT_NAME = "bacnet_request";
export declare const RESPONSE_EVENT_NAME = "bacnet_response";
export declare const COV_EVENT_NAME = "cov_event";
export declare const BACNET_COV_EVENT_NAME = "cov_result_event";
/** progression / battement de cœur d'une requête en cours : `${PROGRESS_EVENT_NAME}_${requestId}` */
export declare const PROGRESS_EVENT_NAME = "bacnet_progress";
/** annulation d'une requête par l'organ : { id } */
export declare const CANCEL_EVENT_NAME = "bacnet_cancel";
/** requêtes de contrôle traitées immédiatement */
export declare const HELLO_REQUEST = "__hello";
export declare const HEALTH_REQUEST = "__health";
/**
 * Version du protocole organ <-> service.
 *  1 : requête / réponse sans échéance (versions précédentes)
 *  2 : échéance par requête, file à priorités, progression, annulation, poignée de main
 */
export declare const IPC_PROTOCOL_VERSION = 2;
export declare const REQUEST_RESPONSE_STATES: {
    readonly success: "success";
    readonly error: "error";
};
export declare const COV_EVENTS_NAMES: {
    readonly subscribed: "subscribed";
    readonly subscribe: "subscribe";
    readonly failed: "failed";
    readonly changed: "changed";
    readonly renewalStart: "renewalStart";
    readonly unsubscribe: "unsubscribe";
    readonly unsubscribed: "unsubscribed";
    readonly error: "error";
    readonly exit: "exit";
};
