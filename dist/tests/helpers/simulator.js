"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SimDevice = void 0;
exports.defaultObjects = defaultObjects;
/*
 * Simulateur d'automates BACnet/IP (tests, démonstration, formation).
 * Chaque automate virtuel écoute sur son propre port UDP et répond à :
 *   Who-Is (I-Am unicast), ReadProperty, ReadPropertyMultiple (y compris ALL), WriteProperty
 *   (Priority_Array 16 niveaux + relinquish), SubscribeCOV (notifications non confirmées),
 *   GetAlarmSummary.
 *
 *   node dist/test/simulator.js --devices 5 --base-port 47900 --peer-port 47808
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Bacnet = require("bacstack");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const baNpdu = require("bacstack/lib/npdu");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const baApdu = require("bacstack/lib/apdu");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const baBvlc = require("bacstack/lib/bvlc");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const baServices = require("bacstack/lib/services");
const E = Bacnet.enum;
const T = E.ApplicationTags;
const P = E.PropertyIdentifier;
const O = E.ObjectType;
const pvTag = (type) => [O.BINARY_INPUT, O.BINARY_OUTPUT, O.BINARY_VALUE].includes(type) ? T.ENUMERATED : [O.MULTI_STATE_INPUT, O.MULTI_STATE_OUTPUT, O.MULTI_STATE_VALUE].includes(type) ? T.UNSIGNED_INTEGER : T.REAL;
const COMMANDABLE = [O.ANALOG_OUTPUT, O.BINARY_OUTPUT, O.MULTI_STATE_OUTPUT, O.ANALOG_VALUE, O.BINARY_VALUE, O.MULTI_STATE_VALUE];
class SimDevice {
    constructor(cfg, peerPort = 47808) {
        this.cfg = cfg;
        this.peerPort = peerPort;
        this.objects = new Map();
        this.subs = [];
        this.writes = [];
        for (const o of cfg.objects || defaultObjects()) {
            if (COMMANDABLE.includes(o.type) && !o.priorityArray) {
                o.priorityArray = new Array(16).fill(null);
                if (o.relinquishDefault === undefined)
                    o.relinquishDefault = o.pv;
            }
            this.objects.set(`${o.type}:${o.instance}`, o);
        }
    }
    bitstring(bits) {
        const bytes = [];
        bits.forEach((b, i) => {
            if (b)
                bytes[i >> 3] = (bytes[i >> 3] || 0) | (1 << (i & 7));
            else
                bytes[i >> 3] = bytes[i >> 3] || 0;
        });
        return { value: bytes, bitsUsed: bits.length };
    }
    servicesBits() {
        const bits = new Array(40).fill(false);
        const S = E.ServicesSupported;
        for (const s of [S.READ_PROPERTY, S.WRITE_PROPERTY, S.WHO_IS, S.I_AM, S.GET_ALARM_SUMMARY, S.TIME_SYNCHRONIZATION, S.REINITIALIZE_DEVICE])
            bits[s] = true;
        if (this.cfg.supportsRpm !== false)
            bits[S.READ_PROPERTY_MULTIPLE] = true;
        if (this.cfg.supportsCov !== false)
            bits[S.SUBSCRIBE_COV] = true;
        return this.bitstring(bits);
    }
    effectivePv(o) {
        if (o.priorityArray) {
            const v = o.priorityArray.find((x) => x !== null && x !== undefined);
            return v !== undefined ? v : o.relinquishDefault;
        }
        return o.pv;
    }
    /** Renvoie la liste de valeurs applicatives d'une propriété, ou null si inconnue */
    prop(objType, instance, pid, index) {
        var _a, _b, _c, _d;
        if (objType === O.DEVICE) {
            if (instance !== this.cfg.deviceId && instance !== 4194303)
                return null;
            const objList = [{ type: T.OBJECTIDENTIFIER, value: { type: O.DEVICE, instance: this.cfg.deviceId } }, ...Array.from(this.objects.values()).map((o) => ({ type: T.OBJECTIDENTIFIER, value: { type: o.type, instance: o.instance } }))];
            switch (pid) {
                case P.OBJECT_IDENTIFIER:
                    return [{ type: T.OBJECTIDENTIFIER, value: { type: O.DEVICE, instance: this.cfg.deviceId } }];
                case P.OBJECT_NAME:
                    return [{ type: T.CHARACTER_STRING, value: this.cfg.name }];
                case P.OBJECT_TYPE:
                    return [{ type: T.ENUMERATED, value: O.DEVICE }];
                case P.DESCRIPTION:
                    return [{ type: T.CHARACTER_STRING, value: `Automate simulé ${this.cfg.name}` }];
                case P.LOCATION:
                    return [{ type: T.CHARACTER_STRING, value: "Local technique R+0" }];
                case P.VENDOR_IDENTIFIER:
                    return [{ type: T.UNSIGNED_INTEGER, value: (_a = this.cfg.vendorId) !== null && _a !== void 0 ? _a : 999 }];
                case P.VENDOR_NAME:
                    return [{ type: T.CHARACTER_STRING, value: (_b = this.cfg.vendorName) !== null && _b !== void 0 ? _b : "SpinalSim" }];
                case P.MODEL_NAME:
                    return [{ type: T.CHARACTER_STRING, value: (_c = this.cfg.modelName) !== null && _c !== void 0 ? _c : "SIM-1000" }];
                case P.FIRMWARE_REVISION:
                    return [{ type: T.CHARACTER_STRING, value: "1.4.2" }];
                case P.APPLICATION_SOFTWARE_VERSION:
                    return [{ type: T.CHARACTER_STRING, value: "app-2026.11" }];
                case P.PROTOCOL_VERSION:
                    return [{ type: T.UNSIGNED_INTEGER, value: 1 }];
                case P.PROTOCOL_REVISION:
                    return [{ type: T.UNSIGNED_INTEGER, value: 14 }];
                case P.SYSTEM_STATUS:
                    return [{ type: T.ENUMERATED, value: 0 }];
                case P.MAX_APDU_LENGTH_ACCEPTED:
                    return [{ type: T.UNSIGNED_INTEGER, value: 1476 }];
                case P.SEGMENTATION_SUPPORTED:
                    return [{ type: T.ENUMERATED, value: (_d = this.cfg.segmentation) !== null && _d !== void 0 ? _d : 3 }];
                case P.DATABASE_REVISION:
                    return [{ type: T.UNSIGNED_INTEGER, value: 7 }];
                case P.PROTOCOL_SERVICES_SUPPORTED:
                    return [{ type: T.BIT_STRING, value: this.servicesBits() }];
                case P.OBJECT_LIST: {
                    const quirks = this.cfg.objectListQuirks || [];
                    if (index === 0)
                        return quirks.includes("noCount") ? null : [{ type: T.UNSIGNED_INTEGER, value: objList.length }];
                    if (index !== undefined && index !== 0xffffffff) {
                        if (objList[index - 1])
                            return [objList[index - 1]];
                        if (quirks.includes("repeatLast"))
                            return [objList[objList.length - 1]];
                        if (quirks.includes("emptyAfterEnd"))
                            return [];
                        return null;
                    }
                    return objList;
                }
                case P.LOCAL_DATE:
                    return [{ type: T.DATE, value: new Date() }];
                case P.LOCAL_TIME:
                    return [{ type: T.TIME, value: new Date() }];
                default:
                    return null;
            }
        }
        const o = this.objects.get(`${objType}:${instance}`);
        if (!o)
            return null;
        const tag = pvTag(o.type);
        switch (pid) {
            case P.OBJECT_IDENTIFIER:
                return [{ type: T.OBJECTIDENTIFIER, value: { type: o.type, instance: o.instance } }];
            case P.OBJECT_NAME:
                return [{ type: T.CHARACTER_STRING, value: o.name }];
            case P.OBJECT_TYPE:
                return [{ type: T.ENUMERATED, value: o.type }];
            case P.DESCRIPTION:
                return o.description !== undefined ? [{ type: T.CHARACTER_STRING, value: o.description }] : null;
            case P.PRESENT_VALUE:
                return [{ type: tag, value: this.effectivePv(o) }];
            case P.STATUS_FLAGS:
                return [{ type: T.BIT_STRING, value: this.bitstring([!!o.inAlarm, !!o.fault, !!o.overridden, !!o.outOfService]) }];
            case P.EVENT_STATE:
                return [{ type: T.ENUMERATED, value: o.inAlarm ? 3 : 0 }];
            case P.OUT_OF_SERVICE:
                return [{ type: T.BOOLEAN, value: !!o.outOfService }];
            case P.RELIABILITY:
                return [{ type: T.ENUMERATED, value: o.fault ? 7 /* unreliable_other */ : 0 }];
            case P.UNITS:
                return o.units !== undefined ? [{ type: T.ENUMERATED, value: o.units }] : null;
            case P.MIN_PRES_VALUE:
                return o.min !== undefined ? [{ type: T.REAL, value: o.min }] : null;
            case P.MAX_PRES_VALUE:
                return o.max !== undefined ? [{ type: T.REAL, value: o.max }] : null;
            case P.COV_INCREMENT:
                return tag === T.REAL ? [{ type: T.REAL, value: 0.5 }] : null;
            case P.PRIORITY_ARRAY:
                if (!o.priorityArray)
                    return null;
                if (index === 0)
                    return [{ type: T.UNSIGNED_INTEGER, value: 16 }];
                return o.priorityArray.map((v) => (v === null ? { type: T.NULL, value: null } : { type: tag, value: v }));
            case P.RELINQUISH_DEFAULT:
                return o.priorityArray ? [{ type: tag, value: o.relinquishDefault }] : null;
            case P.STATE_TEXT:
                return o.stateText ? o.stateText.map((s) => ({ type: T.CHARACTER_STRING, value: s })) : null;
            case P.ACTIVE_TEXT:
                return tag === T.ENUMERATED ? [{ type: T.CHARACTER_STRING, value: "Marche" }] : null;
            case P.INACTIVE_TEXT:
                return tag === T.ENUMERATED ? [{ type: T.CHARACTER_STRING, value: "Arrêt" }] : null;
            default:
                return null;
        }
    }
    allProps(type) {
        if (type === O.DEVICE)
            return [P.OBJECT_IDENTIFIER, P.OBJECT_NAME, P.OBJECT_TYPE, P.VENDOR_NAME, P.MODEL_NAME, P.PROTOCOL_SERVICES_SUPPORTED];
        return [P.OBJECT_IDENTIFIER, P.OBJECT_NAME, P.OBJECT_TYPE, P.PRESENT_VALUE, P.STATUS_FLAGS, P.EVENT_STATE, P.OUT_OF_SERVICE, P.UNITS, P.PRIORITY_ARRAY, P.RELINQUISH_DEFAULT, P.DESCRIPTION];
    }
    start() {
        return __awaiter(this, void 0, void 0, function* () {
            var _a, _b;
            this.client = new Bacnet({ port: this.cfg.port, interface: this.cfg.address || "127.0.0.1", broadcastAddress: "127.255.255.255", apduTimeout: 2000 });
            const peer = (address) => ({ address, port: this.peerPort });
            const delay = (fn) => (this.cfg.responseDelayMs ? setTimeout(fn, this.cfg.responseDelayMs) : fn());
            this.client.on("whoIs", (d) => {
                if (this.cfg.answerWhoIs === false)
                    return;
                const { lowLimit, highLimit } = d;
                if (lowLimit !== undefined && highLimit !== undefined && (this.cfg.deviceId < lowLimit || this.cfg.deviceId > highLimit))
                    return;
                this.sendIAm(peer(d.address));
            });
            this.client.on("readProperty", (d) => delay(() => {
                const { objectId, property } = d.request;
                const idx = property.index === 0xffffffff ? undefined : property.index;
                const v = this.prop(objectId.type, objectId.instance, property.id, idx);
                if (v === null) {
                    const unknownObj = objectId.type !== O.DEVICE && !this.objects.has(`${objectId.type}:${objectId.instance}`);
                    return this.client.errorResponse(peer(d.address), E.ConfirmedServiceChoice.READ_PROPERTY, d.invokeId, unknownObj ? 1 : 2, unknownObj ? 31 : 32);
                }
                const oid = objectId.type === O.DEVICE ? { type: O.DEVICE, instance: this.cfg.deviceId } : objectId;
                this.client.readPropertyResponse(peer(d.address), d.invokeId, oid, property, v);
            }));
            this.client.on("readPropertyMultiple", (d) => delay(() => {
                if (this.cfg.supportsRpm === false)
                    return this.client.errorResponse(peer(d.address), E.ConfirmedServiceChoice.READ_PROPERTY_MULTIPLE, d.invokeId, 5, 0);
                const values = d.request.properties.map((spec) => {
                    const oid = spec.objectId.type === O.DEVICE ? { type: O.DEVICE, instance: this.cfg.deviceId } : spec.objectId;
                    let props = spec.properties;
                    if (props.length === 1 && props[0].id === P.ALL)
                        props = this.allProps(spec.objectId.type).map((id) => ({ id, index: 0xffffffff }));
                    return {
                        objectId: oid,
                        values: props.map((p) => {
                            var _a;
                            const v = this.prop(spec.objectId.type, spec.objectId.instance, p.id, p.index === 0xffffffff ? undefined : p.index);
                            return { property: { id: p.id, index: (_a = p.index) !== null && _a !== void 0 ? _a : 0xffffffff }, value: v === null ? [{ value: { type: "BacnetError", errorClass: 2, errorCode: 32 } }] : v };
                        }),
                    };
                });
                this.client.readPropertyMultipleResponse(peer(d.address), d.invokeId, values);
            }));
            this.client.on("writeProperty", (d) => {
                const { objectId, value } = d.request;
                const o = this.objects.get(`${objectId.type}:${objectId.instance}`);
                const svc = E.ConfirmedServiceChoice.WRITE_PROPERTY;
                if (!o)
                    return this.client.errorResponse(peer(d.address), svc, d.invokeId, 1, 31);
                if (value.property.id !== P.PRESENT_VALUE && value.property.id !== P.OUT_OF_SERVICE)
                    return this.client.errorResponse(peer(d.address), svc, d.invokeId, 2, 40);
                const v = value.value[0];
                this.writes.push({ object: `${objectId.type}:${objectId.instance}`, tag: v === null || v === void 0 ? void 0 : v.type, value: v === null || v === void 0 ? void 0 : v.value, priority: value.priority });
                if (value.property.id === P.OUT_OF_SERVICE) {
                    o.outOfService = !!v.value;
                }
                else {
                    const expected = pvTag(o.type);
                    if (v.type !== T.NULL && v.type !== expected)
                        return this.client.errorResponse(peer(d.address), svc, d.invokeId, 2, 9 /* invalid-data-type */);
                    if (o.priorityArray) {
                        const prio = value.priority && value.priority >= 1 && value.priority <= 16 ? value.priority : 16;
                        o.priorityArray[prio - 1] = v.type === T.NULL ? null : v.value;
                    }
                    else if ([O.ANALOG_INPUT, O.BINARY_INPUT, O.MULTI_STATE_INPUT].includes(o.type) && !o.outOfService) {
                        return this.client.errorResponse(peer(d.address), svc, d.invokeId, 2, 40 /* write-access-denied */);
                    }
                    else
                        o.pv = v.value;
                }
                this.client.simpleAckResponse(peer(d.address), svc, d.invokeId);
                this.notify(o);
            });
            this.client.on("subscribeCOV", (d) => {
                const r = d.request;
                const svc = E.ConfirmedServiceChoice.SUBSCRIBE_COV;
                if (this.cfg.supportsCov === false)
                    return this.client.errorResponse(peer(d.address), svc, d.invokeId, 5, 0);
                const key = `${r.monitoredObjectId.type}:${r.monitoredObjectId.instance}`;
                const o = this.objects.get(key);
                if (!o)
                    return this.client.errorResponse(peer(d.address), svc, d.invokeId, 1, 31);
                this.subs = this.subs.filter((s) => !(s.address === d.address && s.processId === r.subscriberProcessId && s.objectKey === key));
                if (!r.cancellationRequest)
                    this.subs.push({ address: d.address, port: this.peerPort, processId: r.subscriberProcessId, objectKey: key, expires: r.lifetime ? Date.now() + r.lifetime * 1000 : Infinity });
                this.client.simpleAckResponse(peer(d.address), svc, d.invokeId);
                if (!r.cancellationRequest)
                    setTimeout(() => this.notify(o, true), 20);
            });
            this.client.on("getAlarmSummary", (d) => {
                // non implémenté en détail : liste vide
                this.client.simpleAckResponse(peer(d.address), E.ConfirmedServiceChoice.GET_ALARM_SUMMARY, d.invokeId);
            });
            yield new Promise((r) => {
                this.client._transport.once("listening", () => r());
            });
            // valeurs dynamiques
            this.timer = setInterval(() => {
                const t = Date.now() / 1000;
                for (const o of this.objects.values()) {
                    if (!o.generator || o.outOfService)
                        continue;
                    const nv = o.generator(t);
                    if (nv !== o.pv) {
                        o.pv = nv;
                        this.notify(o);
                    }
                }
            }, 250);
            (_b = (_a = this.timer).unref) === null || _b === void 0 ? void 0 : _b.call(_a);
        });
    }
    sendIAm(receiver) {
        var _a, _b;
        const buffer = this.client._getBuffer();
        baNpdu.encode(buffer, E.NpduControlPriority.NORMAL_MESSAGE, receiver);
        baApdu.encodeUnconfirmedServiceRequest(buffer, E.PduTypes.UNCONFIRMED_REQUEST, E.UnconfirmedServiceChoice.I_AM);
        baServices.iAmBroadcast.encode(buffer, this.cfg.deviceId, 1476, (_a = this.cfg.segmentation) !== null && _a !== void 0 ? _a : 3, (_b = this.cfg.vendorId) !== null && _b !== void 0 ? _b : 999);
        baBvlc.encode(buffer.buffer, E.BvlcResultPurpose.ORIGINAL_UNICAST_NPDU, buffer.offset);
        this.client._transport.send(buffer.buffer, buffer.offset, receiver);
    }
    /** Envoie une notification COV non confirmée à chaque abonné de l'objet */
    notify(o, force = false) {
        const key = `${o.type}:${o.instance}`;
        const now = Date.now();
        this.subs = this.subs.filter((s) => s.expires > now);
        for (const s of this.subs) {
            if (s.objectKey !== key)
                continue;
            const buffer = this.client._getBuffer();
            const receiver = { address: s.address, port: s.port };
            baNpdu.encode(buffer, E.NpduControlPriority.NORMAL_MESSAGE, receiver);
            baApdu.encodeUnconfirmedServiceRequest(buffer, E.PduTypes.UNCONFIRMED_REQUEST, E.UnconfirmedServiceChoice.UNCONFIRMED_COV_NOTIFICATION);
            const values = [
                { property: { id: P.PRESENT_VALUE, index: 0xffffffff }, value: this.prop(o.type, o.instance, P.PRESENT_VALUE) },
                { property: { id: P.STATUS_FLAGS, index: 0xffffffff }, value: this.prop(o.type, o.instance, P.STATUS_FLAGS) },
            ];
            baServices.covNotify.encode(buffer, s.processId, this.cfg.deviceId, { type: o.type, instance: o.instance }, s.expires === Infinity ? 0 : Math.round((s.expires - now) / 1000), values);
            baBvlc.encode(buffer.buffer, E.BvlcResultPurpose.ORIGINAL_UNICAST_NPDU, buffer.offset);
            this.client._transport.send(buffer.buffer, buffer.offset, receiver);
        }
        void force;
    }
    stop() {
        var _a;
        if (this.timer)
            clearInterval(this.timer);
        try {
            (_a = this.client) === null || _a === void 0 ? void 0 : _a.close();
        }
        catch (_b) {
            /* ignore */
        }
    }
}
exports.SimDevice = SimDevice;
function defaultObjects() {
    return [
        { type: O.ANALOG_INPUT, instance: 1, name: "T_AMB_BUREAU_101", description: "Température ambiante", units: 62, pv: 21.3, min: -20, max: 60, generator: (t) => Math.round((21 + Math.sin(t / 5) * 1.5) * 10) / 10 },
        { type: O.ANALOG_INPUT, instance: 2, name: "T_SOUFFLAGE_CTA1", description: "Température soufflage", units: 62, pv: 18.5, min: -20, max: 60 },
        { type: O.ANALOG_INPUT, instance: 3, name: "T_EXT", description: "Sonde extérieure", units: 62, pv: -99, fault: true, min: -40, max: 60 },
        { type: O.ANALOG_VALUE, instance: 1, name: "CONS_T_CONFORT", description: "Consigne confort", units: 62, pv: 21, min: 15, max: 28 },
        { type: O.ANALOG_OUTPUT, instance: 1, name: "V3V_CHAUD_CTA1", description: "Vanne 3 voies chaud", units: 98, pv: 35, min: 0, max: 100 },
        { type: O.BINARY_INPUT, instance: 1, name: "DEF_POMPE_P1", description: "Défaut pompe P1", pv: 0, inAlarm: true },
        { type: O.BINARY_OUTPUT, instance: 1, name: "CDE_VENTIL_CTA1", description: "Commande ventilateur", pv: 1 },
        { type: O.BINARY_VALUE, instance: 1, name: "MODE_ECO", description: "Mode éco", pv: 0, overridden: true },
        { type: O.MULTI_STATE_VALUE, instance: 1, name: "MODE_CTA1", description: "Mode de fonctionnement", pv: 2, stateText: ["Arrêt", "Confort", "Réduit", "Hors-gel"] },
        { type: O.ANALOG_INPUT, instance: 4, name: "", description: "Point sans nom", units: 95, pv: 0, outOfService: true },
    ];
}
//# sourceMappingURL=simulator.js.map