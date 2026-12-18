export const CLIENT_RESET_EVENT = "clientReset";
export const SERVICE_NAME = "spinal_bacnet_service_global";
export const DEFAULT_PORT = 47810;
export const IPC_RETRY_INTERVAL = 1500;
export const MESSAGE_EVENT_NAME = "bacnet_request";
export const RESPONSE_EVENT_NAME = "bacnet_response";
export const COV_EVENT_NAME = "cov_event";
export const BACNET_COV_EVENT_NAME = "cov_result_event";

/** progression / battement de cœur d'une requête en cours : `${PROGRESS_EVENT_NAME}_${requestId}` */
export const PROGRESS_EVENT_NAME = "bacnet_progress";
/** annulation d'une requête par l'organ : { id } */
export const CANCEL_EVENT_NAME = "bacnet_cancel";
/** requêtes de contrôle traitées immédiatement */
export const HELLO_REQUEST = "__hello";
export const HEALTH_REQUEST = "__health";
/**
 * Version du protocole organ <-> service.
 *  1 : requête / réponse sans échéance (versions précédentes)
 *  2 : échéance par requête, file à priorités, progression, annulation, poignée de main
 */
export const IPC_PROTOCOL_VERSION = 2;

export const REQUEST_RESPONSE_STATES = {
	success: "success",
	error: "error",
} as const;

export const COV_EVENTS_NAMES = {
	subscribed: "subscribed",
	subscribe: "subscribe",
	failed: "failed",
	changed: "changed",
	renewalStart: "renewalStart",
	unsubscribe: "unsubscribe",
	unsubscribed: "unsubscribed",
	error: "error",
	exit: "exit",
} as const;
