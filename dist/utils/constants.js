"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.COV_EVENTS_NAMES = exports.REQUEST_RESPONSE_STATES = exports.IPC_PROTOCOL_VERSION = exports.HEALTH_REQUEST = exports.HELLO_REQUEST = exports.CANCEL_EVENT_NAME = exports.PROGRESS_EVENT_NAME = exports.BACNET_COV_EVENT_NAME = exports.COV_EVENT_NAME = exports.RESPONSE_EVENT_NAME = exports.MESSAGE_EVENT_NAME = exports.IPC_RETRY_INTERVAL = exports.DEFAULT_PORT = exports.SERVICE_NAME = exports.CLIENT_RESET_EVENT = void 0;
exports.CLIENT_RESET_EVENT = "clientReset";
exports.SERVICE_NAME = "spinal_bacnet_service_global";
exports.DEFAULT_PORT = 47810;
exports.IPC_RETRY_INTERVAL = 1500;
exports.MESSAGE_EVENT_NAME = "bacnet_request";
exports.RESPONSE_EVENT_NAME = "bacnet_response";
exports.COV_EVENT_NAME = "cov_event";
exports.BACNET_COV_EVENT_NAME = "cov_result_event";
/** progression / battement de cœur d'une requête en cours : `${PROGRESS_EVENT_NAME}_${requestId}` */
exports.PROGRESS_EVENT_NAME = "bacnet_progress";
/** annulation d'une requête par l'organ : { id } */
exports.CANCEL_EVENT_NAME = "bacnet_cancel";
/** requêtes de contrôle traitées immédiatement */
exports.HELLO_REQUEST = "__hello";
exports.HEALTH_REQUEST = "__health";
/**
 * Version du protocole organ <-> service.
 *  1 : requête / réponse sans échéance (versions précédentes)
 *  2 : échéance par requête, file à priorités, progression, annulation, poignée de main
 */
exports.IPC_PROTOCOL_VERSION = 2;
exports.REQUEST_RESPONSE_STATES = {
    success: "success",
    error: "error",
};
exports.COV_EVENTS_NAMES = {
    subscribed: "subscribed",
    subscribe: "subscribe",
    failed: "failed",
    changed: "changed",
    renewalStart: "renewalStart",
    unsubscribe: "unsubscribe",
    unsubscribed: "unsubscribed",
    error: "error",
    exit: "exit",
};
//# sourceMappingURL=constants.js.map