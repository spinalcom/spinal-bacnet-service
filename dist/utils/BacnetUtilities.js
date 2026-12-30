"use strict";
/*
 * Copyright 2021 SpinalCom - www.spinalcom.com
 *
 * This file is part of SpinalCore.
 *
 * Please read all of the following terms and conditions
 * of the Free Software license Agreement ("Agreement")
 * carefully.
 *
 * This Agreement is a legally binding contract between
 * the Licensee (as defined below) and SpinalCom that
 * sets forth the terms and conditions that govern your
 * use of the Program. By installing and/or using the
 * Program, you agree to abide by all the terms and
 * conditions stated or referenced herein.
 *
 * If you do not agree to abide by these terms and
 * conditions, do not demonstrate your acceptance and do
 * not install or use the Program.
 * You should have received a copy of the license along
 * with this file. If not, see
 * <http://resources.spinalcom.com/licenses.pdf>.
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BacnetUtilities = exports.DeviceLostError = void 0;
const lodash = __importStar(require("lodash"));
const bacstack_1 = __importDefault(require("bacstack"));
const GlobalVariables_1 = require("./GlobalVariables");
const GlobalVariables_2 = require("./GlobalVariables");
const node_events_1 = require("node:events");
const constants_1 = require("./constants");
const functions_1 = require("./functions");
const debug_logs_1 = require("./debug_logs");
const node_perf_hooks_1 = require("node:perf_hooks");
const node_child_process_1 = require("node:child_process");
const broadcastTargets_1 = require("./broadcastTargets");
const requestContext_1 = require("./requestContext");
function pingHost(host) {
    return new Promise((resolve, reject) => {
        const args = process.platform === "win32" ? ["-n", "1", "-w", "2000", host] : process.platform === "darwin" ? ["-n", "-c", "1", "-W", "2000", host] : ["-n", "-c", "1", "-W", "2", host];
        const child = (0, node_child_process_1.spawn)("ping", args, { stdio: ["ignore", "pipe", "ignore"] });
        let output = "";
        let settled = false;
        const timeout = setTimeout(() => {
            child.kill();
            if (settled)
                return;
            settled = true;
            resolve({ reachable: false, responseTimeMs: null });
        }, 3000);
        timeout.unref();
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
            output += chunk;
        });
        child.once("error", (error) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timeout);
            reject(new Error(`Unable to run ICMP ping: ${error.message}`));
        });
        child.once("close", (code) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timeout);
            const match = output.match(/time[=<]([\d.]+)\s*ms/i);
            resolve({
                reachable: code === 0,
                responseTimeMs: code === 0 && match ? Number(match[1]) : null,
            });
        });
    });
}
/** L'automate ne répond plus en cours de lecture : la lecture entière s'arrête. */
class DeviceLostError extends Error {
    constructor(message) {
        super(message);
        this.name = "DeviceLostError";
    }
}
exports.DeviceLostError = DeviceLostError;
/** erreurs qui arrêtent toute la lecture (annulation, automate perdu), au contraire d'un objet illisible */
function isFatalReadError(error) {
    return (error === null || error === void 0 ? void 0 : error.name) === "RequestCancelledError" || (error === null || error === void 0 ? void 0 : error.name) === "DeviceLostError";
}
class BacnetUtilitiesClass extends node_events_1.EventEmitter {
    _debug(scope, message, data) {
        if (typeof data === "undefined") {
            (0, debug_logs_1.printDebugLog)(`[BacnetUtilities] ==> [${scope}] ${message}`);
            return;
        }
        (0, debug_logs_1.printDebugLog)(`[BacnetUtilities] ==> [${scope}] ${message}`, data);
    }
    _getApplicationTagName(typeCode) {
        var _a;
        if (typeof typeCode !== "number")
            return;
        return (_a = Object.entries(GlobalVariables_1.APPLICATION_TAGS).find(([, code]) => code === typeCode)) === null || _a === void 0 ? void 0 : _a[0];
    }
    _summarizeBacnetValue(value) {
        if (Array.isArray(value)) {
            const limit = 20;
            const summary = value.slice(0, limit).map((item) => this._summarizeBacnetValue(item));
            if (value.length > limit)
                summary.push({ truncatedItems: value.length - limit });
            return summary;
        }
        if (!value || typeof value !== "object")
            return value;
        if (typeof value.type === "number" && "value" in value) {
            return {
                typeCode: value.type,
                typeName: this._getApplicationTagName(value.type),
                value: this._summarizeBacnetValue(value.value),
            };
        }
        return Object.fromEntries(Object.entries(value).map(([key, nestedValue]) => [key, this._summarizeBacnetValue(nestedValue)]));
    }
    _summarizeReadPropertyResponse(data) {
        return ((data === null || data === void 0 ? void 0 : data.values) || []).map((property) => {
            var _a, _b;
            return ({
                propertyId: (_a = property.id) !== null && _a !== void 0 ? _a : (_b = data.property) === null || _b === void 0 ? void 0 : _b.id,
                arrayIndex: property.index,
                value: this._summarizeBacnetValue(property.value),
            });
        });
    }
    _summarizeReadPropertyMultipleResponse(data) {
        const objects = (data === null || data === void 0 ? void 0 : data.values) || [];
        const summary = objects.slice(0, 50).map((object) => ({
            objectId: object.objectId,
            properties: (object.values || []).slice(0, 50).map((property) => ({
                propertyId: property.id,
                arrayIndex: property.index,
                value: this._summarizeBacnetValue(property.value),
            })),
        }));
        if (objects.length > 50)
            summary.push({ truncatedObjects: objects.length - 50 });
        return summary;
    }
    _toValidPort(value) {
        if (!value)
            return;
        const port = Number.parseInt(String(value), 10);
        if (!Number.isInteger(port) || port < 1 || port > 65535)
            return;
        return port;
    }
    _toValidTimeout(value) {
        if (!value)
            return;
        const timeout = Number.parseInt(String(value), 10);
        if (!Number.isInteger(timeout) || timeout < 1)
            return;
        return timeout;
    }
    _toValidTtl(value) {
        if (!value)
            return;
        const ttl = Number.parseInt(String(value), 10);
        if (!Number.isInteger(ttl) || ttl < 1 || ttl > 65535)
            return;
        return ttl;
    }
    _toValidDeviceId(value) {
        if (typeof value === "undefined" || value === null)
            return;
        const deviceId = Number.parseInt(String(value), 10);
        if (!Number.isInteger(deviceId) || deviceId < 0 || deviceId > 4194303)
            return;
        return deviceId;
    }
    _configureForeignDeviceRegistration(client) {
        const bbmdAddress = process.env.BACNET_BBMD_ADDRESS;
        if (!bbmdAddress)
            return;
        this._debug("_configureForeignDeviceRegistration", "Attempting foreign device registration", { bbmdAddress });
        const bbmdPort = this._toValidPort(process.env.BACNET_BBMD_PORT) || 47808;
        const bbmdTtl = this._toValidTtl(process.env.BACNET_BBMD_TTL) || 60;
        const bacnetClient = client;
        if (typeof bacnetClient.registerForeignDevice !== "function") {
            this._debug("_configureForeignDeviceRegistration", "registerForeignDevice is not available on this bacstack version");
            return;
        }
        bacnetClient.registerForeignDevice({ address: bbmdAddress, port: bbmdPort }, bbmdTtl, (err) => {
            if (err) {
                this._debug("_configureForeignDeviceRegistration", "Foreign Device Registration failed", err.message || err);
                return;
            }
            this._debug("_configureForeignDeviceRegistration", `Foreign Device Registration active on ${bbmdAddress}:${bbmdPort} (ttl=${bbmdTtl}s)`);
        });
    }
    _resolveDiscoverClientOptions(options) {
        const apduTimeout = this._toValidTimeout(options === null || options === void 0 ? void 0 : options.apduTimeout) || this._toValidTimeout(process.env.BACNET_APDU_TIMEOUT) || 6000;
        const port = this._toValidPort(options === null || options === void 0 ? void 0 : options.port) || this._toValidPort(process.env.BACNET_PORT);
        const iface = (options === null || options === void 0 ? void 0 : options.interface) || process.env.BACNET_INTERFACE;
        const broadcastAddress = (options === null || options === void 0 ? void 0 : options.broadcastAddress) || process.env.BACNET_BROADCAST_ADDRESS;
        const clientOptions = { apduTimeout };
        if (port)
            clientOptions.port = port;
        if (iface)
            clientOptions.interface = iface;
        if (broadcastAddress)
            clientOptions.broadcastAddress = broadcastAddress;
        return clientOptions;
    }
    pingDevice(host) {
        return __awaiter(this, void 0, void 0, function* () {
            const normalizedHost = host === null || host === void 0 ? void 0 : host.trim();
            if (!normalizedHost)
                throw new Error("A device host is required to run an ICMP ping");
            this._debug("pingDevice", `Pinging device at ${normalizedHost}`);
            return pingHost(normalizedHost).then((result) => {
                const { reachable, responseTimeMs } = result;
                const message = reachable ? `Device at ${normalizedHost} is reachable (response time: ${responseTimeMs}ms)` : `Device at ${normalizedHost} is not reachable`;
                this._debug("pingDevice", message);
                return result;
            });
        });
    }
    _toDiscoveryMapKey(address, deviceId, sadr) {
        return `${address || ""}_${deviceId || ""}_${JSON.stringify(sadr || "")}`;
    }
    _mapIAmDevice(device) {
        return {
            address: device.address,
            deviceId: device.deviceId,
            maxApdu: device.maxApdu,
            segmentation: device.segmentation,
            vendorId: device.vendorId,
            SADR: device.SADR,
        };
    }
    _getDiscoverTargets(options) {
        return Array.isArray(options === null || options === void 0 ? void 0 : options.ips) ? options.ips : [];
    }
    _getUnicastTargets(targets) {
        return targets.filter((target) => { var _a; return (!target.process || target.process === "unicast") && ((_a = target.address) === null || _a === void 0 ? void 0 : _a.trim()); }).map((target) => ({ address: target.address, deviceId: target.deviceId }));
    }
    _runTargetedDiscovery(client, targets, fail) {
        var _a;
        this._debug("discoverDevices", "Launching targeted discovery", {
            targets: targets.length,
            unicastTargets: targets.filter((target) => { var _a; return (!target.process || target.process === "unicast") && ((_a = target.address) === null || _a === void 0 ? void 0 : _a.trim()); }).length,
            bbmdTargets: targets.filter((target) => { var _a; return target.process === "bbmd" && ((_a = target.address) === null || _a === void 0 ? void 0 : _a.trim()); }).length,
        });
        for (const target of targets) {
            if (!((_a = target.address) === null || _a === void 0 ? void 0 : _a.trim())) {
                this._debug("discoverDevices", "Skipping target with empty address", { id: target.id, process: target.process });
                continue;
            }
            if (!target.process || target.process === "unicast") {
                this._debug("discoverDevices", "Sending unicast whoIs", target.address);
                client.whoIs({ address: target.address });
                continue;
            }
            if (target.process === "bbmd") {
                this._debug("discoverDevices", "Registering BBMD target", target.address);
                this._registerForeignForDiscovery(client, target.address, (err) => {
                    if (err) {
                        fail(err);
                        return;
                    }
                    this._debug("discoverDevices", "Sending whoIs through BBMD", target.address);
                    client.whoIs();
                });
            }
        }
    }
    /**
     * Who-Is en broadcast. Sans IP définie, un Who-Is part aussi vers le broadcast de chaque interface : 255.255.255.255
     * ne sort que par l'interface de la route par défaut. Une interface en échec (événement « error ») n'arrête pas les autres.
     */
    _sendBroadcastWhoIs(client, clientOptions) {
        client.whoIs();
        if (!(0, broadcastTargets_1.usesAllInterfaces)(clientOptions)) {
            this._debug("discoverDevices", "Sending broadcast whoIs", { interface: clientOptions.interface, broadcastAddress: clientOptions.broadcastAddress });
            return;
        }
        const targets = (0, broadcastTargets_1.listBroadcastTargets)();
        this._debug("discoverDevices", "Sending broadcast whoIs on every interface", targets);
        for (const target of targets)
            client.whoIs({ address: target.broadcast, broadcast: true });
    }
    _registerForeignForDiscovery(client, bbmdAddress, next) {
        const bbmdPort = this._toValidPort(process.env.BACNET_BBMD_PORT) || 47808;
        const bbmdTtl = this._toValidTtl(process.env.BACNET_BBMD_TTL) || 60;
        const currentClient = client;
        this._debug("_registerForeignForDiscovery", "Registering foreign device for discovery", { bbmdAddress, bbmdPort, bbmdTtl });
        if (!bbmdAddress) {
            next(new Error("discoverDevicesDynamic: bbmdAddress is required in bbmd mode"));
            return;
        }
        if (typeof currentClient.registerForeignDevice !== "function") {
            next(new Error("discoverDevicesDynamic: registerForeignDevice is not available on this bacstack version"));
            return;
        }
        currentClient.registerForeignDevice({ address: bbmdAddress, port: bbmdPort }, bbmdTtl, (err) => {
            if (err)
                return next(err);
            this._debug("_registerForeignForDiscovery", "Foreign registration successful");
            next();
        });
    }
    _readPropertyWithClient(client, address, objectId, propertyId, options = {}) {
        this._debug("_readPropertyWithClient", "Request start", { status: "pending", address, objectId, propertyId, options });
        return new Promise((resolve, reject) => {
            client.readProperty(address, null, objectId, propertyId, options, (err, data) => {
                if (err) {
                    this._debug("_readPropertyWithClient", "Request complete", { status: "error", address, objectId, propertyId, error: err.message || err });
                    reject(err);
                    return;
                }
                this._debug("_readPropertyWithClient", "Request complete", {
                    status: "success",
                    address,
                    objectId,
                    propertyId,
                    values: this._summarizeReadPropertyResponse(data),
                });
                resolve(data);
            });
        });
    }
    _extractFirstReadPropertyValue(data) {
        var _a, _b;
        return this._getObjValue((_b = (_a = data === null || data === void 0 ? void 0 : data.values) === null || _a === void 0 ? void 0 : _a[0]) === null || _b === void 0 ? void 0 : _b.value);
    }
    _isValidDeviceName(name) {
        return typeof name === "string" && name.trim().length > 0;
    }
    _ensureDiscoveredDeviceName(client, device) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!device.address)
                return;
            if (this._isValidDeviceName(device.name))
                return device.name;
            const resolvedDeviceId = this._toValidDeviceId(device.deviceId);
            if (typeof resolvedDeviceId === "undefined")
                return;
            try {
                const data = yield this._readPropertyWithClient(client, device.address, { type: GlobalVariables_1.ObjectTypes.OBJECT_DEVICE, instance: resolvedDeviceId }, GlobalVariables_1.PropertyIds.PROP_OBJECT_NAME);
                const name = this._extractFirstReadPropertyValue(data);
                if (!this._isValidDeviceName(name))
                    return;
                return name;
            }
            catch (error) {
                this._debug("_ensureDiscoveredDeviceName", "Failed to read PROP_OBJECT_NAME", { address: device.address, deviceId: device.deviceId, error });
                return;
            }
        });
    }
    _filterUnresponsiveDiscoveredDevices(client, devicesMap) {
        return __awaiter(this, void 0, void 0, function* () {
            yield this._runWithConcurrency(Array.from(devicesMap.entries()), this._DISCOVERY_PROBE_CONCURRENCY, (_a) => __awaiter(this, [_a], void 0, function* ([key, device]) {
                (0, requestContext_1.throwIfCancelled)();
                const name = yield this._ensureDiscoveredDeviceName(client, device);
                if (!this._isValidDeviceName(name)) {
                    this._debug("_filterUnresponsiveDiscoveredDevices", "Dropping device with empty name", { address: device.address, deviceId: device.deviceId });
                    devicesMap.delete(key);
                    return;
                }
                device.name = name;
                devicesMap.set(key, device);
            }));
        });
    }
    _discoverDeviceByReadProperty(client, target) {
        return __awaiter(this, void 0, void 0, function* () {
            var _a, _b, _c;
            this._debug("_discoverDeviceByReadProperty", "Start fallback discovery", target);
            let resolvedDeviceId = this._toValidDeviceId(target.deviceId);
            if (typeof resolvedDeviceId === "undefined") {
                // deviceId inconnu : l'instance joker 4194303 est acceptée par tout équipement BACnet
                // et renvoie son vrai Object_Identifier
                try {
                    const data = yield this._readPropertyWithClient(client, target.address, { type: GlobalVariables_1.ObjectTypes.OBJECT_DEVICE, instance: 4194303 }, GlobalVariables_1.PropertyIds.PROP_OBJECT_IDENTIFIER);
                    resolvedDeviceId = this._toValidDeviceId((_c = (_b = (_a = data === null || data === void 0 ? void 0 : data.values) === null || _a === void 0 ? void 0 : _a[0]) === null || _b === void 0 ? void 0 : _b.value) === null || _c === void 0 ? void 0 : _c.instance);
                }
                catch (error) {
                    this._debug("_discoverDeviceByReadProperty", "Wildcard device read failed", { address: target.address, error });
                }
                if (typeof resolvedDeviceId === "undefined")
                    return;
            }
            const deviceObjectId = { type: GlobalVariables_1.ObjectTypes.OBJECT_DEVICE, instance: resolvedDeviceId };
            const readOptionalValue = (propertyId) => __awaiter(this, void 0, void 0, function* () {
                try {
                    const data = yield this._readPropertyWithClient(client, target.address, deviceObjectId, propertyId);
                    return this._extractFirstReadPropertyValue(data);
                }
                catch (error) {
                    return undefined;
                }
            });
            const [name, description, segmentation, vendorId, maxApdu, objectType] = yield Promise.all([readOptionalValue(GlobalVariables_1.PropertyIds.PROP_OBJECT_NAME), readOptionalValue(GlobalVariables_1.PropertyIds.PROP_DESCRIPTION), readOptionalValue(GlobalVariables_1.PropertyIds.PROP_SEGMENTATION_SUPPORTED), readOptionalValue(GlobalVariables_1.PropertyIds.PROP_VENDOR_IDENTIFIER), readOptionalValue(GlobalVariables_1.PropertyIds.PROP_MAX_APDU_LENGTH_ACCEPTED), readOptionalValue(GlobalVariables_1.PropertyIds.PROP_OBJECT_TYPE)]);
            if (!this._isValidDeviceName(name)) {
                this._debug("_discoverDeviceByReadProperty", "Empty device name, considered unresponsive", { address: target.address, deviceId: resolvedDeviceId });
                return;
            }
            const typeId = typeof objectType === "number" ? objectType : GlobalVariables_1.ObjectTypes.OBJECT_DEVICE;
            const device = {
                id: resolvedDeviceId,
                SADR: "",
                deviceId: resolvedDeviceId,
                name,
                address: target.address,
                typeId: String(typeId),
                type: this._getObjectTypeByCode(typeId),
                description: typeof description === "string" ? description : undefined,
                segmentation: typeof segmentation === "number" ? segmentation : undefined,
                vendorId: typeof vendorId === "number" ? vendorId : undefined,
                maxApdu: typeof maxApdu === "number" ? maxApdu : undefined,
            };
            this._debug("_discoverDeviceByReadProperty", "Fallback discovery succeeded", device);
            return device;
        });
    }
    /**
     * Sonde ReadProperty des cibles unicast qui n'ont pas répondu au Who-Is.
     * Auparavant séquentielle : ~6 s par adresse muette, soit plus de 7 min pour 70 adresses.
     * Maintenant par lots de _DISCOVERY_PROBE_CONCURRENCY, avec progression et arrêt sur annulation.
     */
    _fallbackUnicastDiscoveryWithReadProperty(client, targets, devicesMap) {
        return __awaiter(this, void 0, void 0, function* () {
            const answered = new Set(Array.from(devicesMap.values()).map((device) => device.address));
            const pending = targets.filter((target) => target.address && !answered.has(target.address));
            this._debug("_fallbackUnicastDiscoveryWithReadProperty", "Starting unicast fallback for targets", pending.length);
            let done = 0;
            (0, requestContext_1.reportProgress)({ stage: "discoveryProbe", done, total: pending.length });
            yield this._runWithConcurrency(pending, this._DISCOVERY_PROBE_CONCURRENCY, (target) => __awaiter(this, void 0, void 0, function* () {
                (0, requestContext_1.throwIfCancelled)();
                try {
                    const discovered = yield this._discoverDeviceByReadProperty(client, target);
                    if (discovered) {
                        const key = `${discovered.address || ""}_${discovered.deviceId || ""}_`;
                        devicesMap.set(key, discovered);
                        this._debug("_fallbackUnicastDiscoveryWithReadProperty", "Discovered by readProperty", { target: target.address, deviceId: discovered.deviceId });
                    }
                }
                catch (error) {
                    this._debug("_fallbackUnicastDiscoveryWithReadProperty", `Fallback failed for ${target.address}`, error);
                }
                (0, requestContext_1.reportProgress)({ stage: "discoveryProbe", done: ++done, total: pending.length });
            }));
        });
    }
    /** Exécute worker sur chaque élément, au plus `concurrency` à la fois ; la première erreur interrompt les suivants. */
    _runWithConcurrency(items, concurrency, worker) {
        return __awaiter(this, void 0, void 0, function* () {
            let next = 0;
            const run = () => __awaiter(this, void 0, void 0, function* () {
                while (next < items.length) {
                    const item = items[next++];
                    yield worker(item);
                }
            });
            yield Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, run));
        });
    }
    _getRequiredDeviceAddress(device) {
        const deviceAddress = device.address;
        if (!deviceAddress)
            throw new Error("Device address is required");
        return deviceAddress;
    }
    _buildObjectDetailBaseInfo(device, objectId) {
        return {
            objectId,
            id: objectId.instance,
            typeId: objectId.type,
            type: this._getObjectTypeByCode(objectId.type),
            instance: objectId.instance,
            deviceId: device.deviceId,
        };
    }
    _readDeviceObjectList(device, objectId, deviceAddress, deviceAcceptSegmentation) {
        return __awaiter(this, void 0, void 0, function* () {
            if (deviceAcceptSegmentation) {
                const params = [{ objectId, properties: [{ id: GlobalVariables_1.PropertyIds.PROP_OBJECT_LIST }] }];
                const data = yield this.readPropertyMultiple(deviceAddress, device.SADR, params);
                const dataFormatted = data.values.map((el) => el.values.map((el2) => this._formatCurrentValue(el2.value, el.objectId.type)));
                return lodash.flattenDeep(dataFormatted);
            }
            const data = yield this.readProperty(deviceAddress, device.SADR, objectId, GlobalVariables_1.PropertyIds.PROP_OBJECT_LIST);
            return data.values;
        });
    }
    _recoverDeviceObjectListFromError(error, device, objectId, deviceAddress, deviceAcceptSegmentation) {
        return __awaiter(this, void 0, void 0, function* () {
            var _a, _b;
            // Abort 4 : segmentation non supportée ; Abort 1 : réponse trop longue pour l'automate
            if (((_a = error === null || error === void 0 ? void 0 : error.message) === null || _a === void 0 ? void 0 : _a.match(/reason:[14]\b/i)) || ((_b = error === null || error === void 0 ? void 0 : error.message) === null || _b === void 0 ? void 0 : _b.match(/err_timeout/i))) {
                return this.getItemListByFragment(device, objectId);
            }
            if (deviceAcceptSegmentation) {
                const data = yield this.readProperty(deviceAddress, device.SADR, objectId, GlobalVariables_1.PropertyIds.PROP_OBJECT_LIST);
                return data.values;
            }
            throw error;
        });
    }
    _readObjectPropertiesSequentially(deviceAddress, sadr, objectId, properties, itemInfo) {
        return __awaiter(this, void 0, void 0, function* () {
            let failedCount = 0;
            while (properties.length > 0) {
                try {
                    const property = properties.shift();
                    if (typeof property === "undefined")
                        continue;
                    const formated = yield this._getPropertyValue(deviceAddress, sadr, objectId, property);
                    for (const key in formated) {
                        itemInfo[key] = formated[key];
                    }
                }
                catch (error) {
                    failedCount++;
                }
            }
            return failedCount;
        });
    }
    constructor() {
        super();
        this._client = null;
        this._DISCOVERY_WAIT_MS = 15 * 1000;
        this._POINT_READ_CONCURRENCY = 8;
        this._TIMEOUTS_BEFORE_DEVICE_CHECK = 3;
        /** borne de sécurité de la lecture élément par élément (aucun automate réel n'en approche) */
        this._MAX_OBJECT_LIST_ITEMS = Number.parseInt(process.env.BACNET_MAX_OBJECT_LIST_ITEMS || "", 10) || 20000;
        /** au-delà de cette proportion d'éléments illisibles, la liste est considérée comme non fiable */
        this._MAX_FRAGMENT_FAILURE_RATIO = 0.2;
        /**
         * Automate perdu en cours de lecture : après un paquet ou un objet illisible (chacun coûte déjà plusieurs
         * délais réseau), ou après quelques éléments d'Object_List illisibles de suite, on revérifie qu'il répond
         * (une lecture, immédiate s'il est en ligne) ; s'il ne répond plus, la lecture s'arrête au lieu d'enchaîner
         * les délais réseau jusqu'au plafond de la requête.
         */
        this._LOST_DEVICE_DETAIL_STEPS = 1;
        /** relecture des noms manquants : abandon après ce nombre de délais dépassés d'affilée */
        this._MAX_NAME_TIMEOUTS = 3;
        this._LOST_DEVICE_LIST_ITEMS = 3;
        /** nombre de cibles sondées en parallèle à la fin d'une découverte unicast */
        this._DISCOVERY_PROBE_CONCURRENCY = Number.parseInt(process.env.BACNET_DISCOVERY_PROBE_CONCURRENCY || "", 10) || 8;
        ////////////////////////////////////////////////////////////////
        ////                  READ BACNET DATA                        //
        ////////////////////////////////////////////////////////////////
        /**
         * Taille maximale de paquet demandée aux automates dont les grandes réponses se perdent (clé : adresse + SADR).
         * `maxApdu` absent : la réduction a été essayée sans succès, inutile de la retenter à chaque lecture.
         */
        this._packetLimits = new Map();
        this._PACKET_LIMIT_TTL_MS = 24 * 60 * 60 * 1000;
        this._PACKET_RETRY_PAUSE_MS = 5 * 60 * 1000;
        this._REDUCED_MAX_APDU = bacstack_1.default.enum.MaxApduLengthAccepted.OCTETS_1024;
        /** éléments d'Object_List demandés par requête : réduit si l'automate refuse, 1 = élément par élément */
        this._OBJECT_LIST_BATCHES = [25, 8, 1];
        this._capabilityCache = new Map();
        this._CAPABILITY_TTL_MS = 60 * 60 * 1000;
    }
    static getInstance() {
        if (!this.instance)
            this.instance = new BacnetUtilitiesClass();
        return this.instance;
    }
    createNewBacnetClient(timeout = 3000) {
        const apduTimeout = this._toValidTimeout(process.env.BACNET_APDU_TIMEOUT) || timeout;
        const port = this._toValidPort(process.env.BACNET_PORT);
        const interfaceAddress = process.env.BACNET_INTERFACE;
        const broadcastAddress = process.env.BACNET_BROADCAST_ADDRESS;
        const options = { apduTimeout };
        if (port)
            options.port = port;
        if (interfaceAddress)
            options.interface = interfaceAddress;
        if (broadcastAddress)
            options.broadcastAddress = broadcastAddress;
        this._debug("createNewBacnetClient", "Creating BACnet client", options);
        const client = new bacstack_1.default(options);
        this._listenClientErrorEvent(client);
        this._configureForeignDeviceRegistration(client);
        this._debug("createNewBacnetClient", "BACnet client created");
        return client;
    }
    getClient() {
        if (!this._client) {
            this._debug("getClient", "No shared client found, creating one");
            this._client = this.createNewBacnetClient();
        }
        return this._client;
    }
    discoverDevices(options) {
        const waitMs = this._DISCOVERY_WAIT_MS;
        this._debug("discoverDevices", "Discovery requested", {
            mode: (options === null || options === void 0 ? void 0 : options.mode) || "broadcast",
            clientOptions: this._resolveDiscoverClientOptions(options),
            targets: (options === null || options === void 0 ? void 0 : options.ips) || [],
        });
        return new Promise((resolve, reject) => {
            var _a, _b;
            const mode = (options === null || options === void 0 ? void 0 : options.mode) || "broadcast";
            const targets = this._getDiscoverTargets(options);
            const unicastTargets = this._getUnicastTargets(targets);
            const clientOptions = this._resolveDiscoverClientOptions(options);
            const sharedClientOptions = this._resolveDiscoverClientOptions();
            const useSharedClient = clientOptions.port === sharedClientOptions.port && clientOptions.interface === sharedClientOptions.interface && clientOptions.broadcastAddress === sharedClientOptions.broadcastAddress;
            const discoveryClient = useSharedClient ? this.getClient() : new bacstack_1.default(clientOptions);
            const devicesMap = new Map();
            let settled = false;
            let lastIAmAt = Date.now();
            const onIAm = (device) => {
                lastIAmAt = Date.now();
                const key = this._toDiscoveryMapKey(device.address, device.deviceId, device.SADR);
                this._debug("discoverDevices", "Received iAm", { address: device.address, deviceId: device.deviceId });
                devicesMap.set(key, this._mapIAmDevice(device));
            };
            const onError = (err) => {
                this._debug("discoverDevices", "Discovery client error", (err === null || err === void 0 ? void 0 : err.message) || err);
            };
            // Cleanup and finalize functions for the discovery process
            const cleanup = () => {
                this._debug("discoverDevices", "Cleanup discovery listeners and socket", { sharedClient: useSharedClient });
                discoveryClient.removeListener("iAm", onIAm);
                discoveryClient.removeListener("error", onError);
                if (!useSharedClient) {
                    try {
                        discoveryClient.close();
                    }
                    catch (error) {
                        this._debug("discoverDevices", "Close error", error);
                    }
                }
            };
            // Finalize the discovery process by cleaning up and resolving the promise with discovered devices
            const finalize = () => __awaiter(this, void 0, void 0, function* () {
                if (settled)
                    return;
                settled = true;
                this._debug("discoverDevices", "Finalize discovery", { devicesFound: devicesMap.size });
                try {
                    // sonde ReadProperty pour CHAQUE cible unicast qui n'a pas répondu au Who-Is
                    // (auparavant uniquement quand aucun automate n'avait répondu)
                    if (unicastTargets.length > 0) {
                        yield this._fallbackUnicastDiscoveryWithReadProperty(discoveryClient, unicastTargets, devicesMap);
                    }
                    if (devicesMap.size > 0) {
                        yield this._filterUnresponsiveDiscoveredDevices(discoveryClient, devicesMap);
                    }
                }
                catch (error) {
                    // annulation / échéance : auparavant une erreur ici laissait la promesse sans réponse
                    cleanup();
                    reject(error);
                    return;
                }
                cleanup();
                this._debug("discoverDevices", "Discovery finished", { devicesFound: devicesMap.size });
                resolve(Array.from(devicesMap.values()));
            });
            // Handle discovery failure by cleaning up and rejecting the promise
            const fail = (err) => {
                if (settled)
                    return;
                settled = true;
                this._debug("discoverDevices", "Discovery failed", err.message || err);
                cleanup();
                reject(err);
            };
            discoveryClient.on("iAm", onIAm);
            discoveryClient.on("error", onError);
            // Fin anticipée : dès que le réseau est calme (plus d'I-Am depuis quietMs), au lieu d'attendre
            // systématiquement waitMs (15 s). BACNET_DISCOVERY_QUIET_MS=0 restaure l'ancien comportement.
            const startedAt = Date.now();
            const quietMs = Number((_a = process.env.BACNET_DISCOVERY_QUIET_MS) !== null && _a !== void 0 ? _a : 2000);
            const minWaitMs = Number((_b = process.env.BACNET_DISCOVERY_MIN_WAIT_MS) !== null && _b !== void 0 ? _b : 2000);
            const watcher = setInterval(() => {
                var _a;
                if ((_a = (0, requestContext_1.currentRequest)()) === null || _a === void 0 ? void 0 : _a.cancelled) {
                    clearInterval(watcher);
                    fail(new Error("discoverDevices: request cancelled"));
                    return;
                }
                const now = Date.now();
                const elapsed = now - startedAt;
                const quiet = quietMs > 0 && elapsed >= minWaitMs && now - lastIAmAt >= quietMs;
                if (elapsed >= waitMs || quiet || settled) {
                    clearInterval(watcher);
                    this._debug("discoverDevices", quiet ? "Network quiet, finishing early" : "Discovery timeout reached", { elapsed, devices: devicesMap.size });
                    void finalize();
                }
            }, 200);
            try {
                if (targets.length > 0) {
                    this._runTargetedDiscovery(discoveryClient, targets, fail);
                    return;
                }
                if (mode === "unicast") {
                    fail(new Error("discoverDevices: ips is required in unicast mode"));
                    return;
                }
                this._sendBroadcastWhoIs(discoveryClient, clientOptions);
            }
            catch (error) {
                fail(error);
            }
        });
    }
    _listenClientErrorEvent(client) {
        client.on("close", () => {
            // printDebugLog("client closed");
            // this._client = null;
        });
        client.on("timeout", (payload) => {
            (0, debug_logs_1.printDebugLog)("client timeout", payload || "");
        });
        client.on("error", (err) => {
            (0, debug_logs_1.printDebugLog)("error client", err.message);
        });
    }
    [constants_1.CLIENT_RESET_EVENT]() {
        this._debug("CLIENT_RESET_EVENT", "Resetting shared BACnet client");
        if (this._client) {
            try {
                this._client.close();
            }
            catch (error) {
                this._debug("CLIENT_RESET_EVENT", "Error while closing BACnet client", error);
            }
        }
        this._client = null;
        this._client = this.createNewBacnetClient();
        this.emit(constants_1.CLIENT_RESET_EVENT, this._client);
        this._debug("CLIENT_RESET_EVENT", "Shared BACnet client reset complete");
        return this._client;
    }
    /** automates lus en paquets réduits (santé du service) : le réseau perd leurs grandes réponses */
    reducedPacketDevices() {
        const now = Date.now();
        return Array.from(this._packetLimits.entries())
            .filter(([, limit]) => limit.maxApdu !== undefined && limit.until > now)
            .map(([key]) => ({ address: key.split("|")[0], maxBytes: 1024 }));
    }
    /** La réponse peut-elle dépasser 1024 octets ? Estimation : une propriété texte ~64 octets, les autres ~16. */
    _mayExceedReducedPacket(requests) {
        const lists = [GlobalVariables_1.PropertyIds.PROP_OBJECT_LIST, GlobalVariables_1.PropertyIds.PROP_STATE_TEXT];
        const texts = [GlobalVariables_1.PropertyIds.PROP_OBJECT_NAME, GlobalVariables_1.PropertyIds.PROP_DESCRIPTION];
        let size = 0;
        for (const { properties } of requests) {
            for (const property of properties) {
                const id = Number(property.id);
                if (lists.includes(id) && property.index === undefined)
                    return true; // un seul élément demandé : petite réponse
                size += texts.includes(id) ? 64 : 16;
            }
        }
        return size > 1024;
    }
    /**
     * Un VPN ou un tunnel peut perdre les paquets de ~1500 octets : l'automate répond, mais sa réponse n'arrive
     * jamais et la lecture finit en ERR_TIMEOUT. Une lecture à grande réponse sans réponse est donc retentée une
     * fois en 1024 octets ; si elle passe, la limite est retenue pour les lectures suivantes de cet automate.
     * Les petites lectures ne sont pas retentées : un automate éteint ne coûte pas plus cher au polling.
     */
    _readWithPacketLimit(address, sadr, mayBeLarge, send) {
        return __awaiter(this, void 0, void 0, function* () {
            var _a, _b;
            const key = `${address}|${sadr && typeof sadr === "object" && Object.keys(sadr).length > 0 ? JSON.stringify(sadr) : ""}`;
            const activeLimit = () => {
                const entry = this._packetLimits.get(key);
                return entry && entry.until > Date.now() ? entry : undefined;
            };
            const known = activeLimit();
            if ((known === null || known === void 0 ? void 0 : known.maxApdu) !== undefined)
                return send(known.maxApdu);
            try {
                return yield send();
            }
            catch (error) {
                if (!mayBeLarge || !/ERR_TIMEOUT/i.test(String((error === null || error === void 0 ? void 0 : error.message) || error)))
                    throw error;
                // une lecture parallèle a pu trancher pendant l'attente
                const current = activeLimit();
                if (current && current.maxApdu === undefined)
                    throw error;
                (0, requestContext_1.throwIfCancelled)();
                let data;
                try {
                    data = yield send(this._REDUCED_MAX_APDU);
                }
                catch (retryError) {
                    if (!/ERR_TIMEOUT/i.test(String((retryError === null || retryError === void 0 ? void 0 : retryError.message) || retryError)))
                        throw retryError;
                    if (((_a = activeLimit()) === null || _a === void 0 ? void 0 : _a.maxApdu) === undefined)
                        this._packetLimits.set(key, { until: Date.now() + this._PACKET_RETRY_PAUSE_MS });
                    throw error;
                }
                if (((_b = activeLimit()) === null || _b === void 0 ? void 0 : _b.maxApdu) === undefined) {
                    console.warn(`[BACnet] ${address} : les grandes réponses se perdent sur le réseau (VPN ou tunnel ?), paquets limités à 1024 octets pour cet automate.`);
                }
                this._packetLimits.set(key, { maxApdu: this._REDUCED_MAX_APDU, until: Date.now() + this._PACKET_LIMIT_TTL_MS });
                return data;
            }
        });
    }
    readPropertyMultiple(address, sadr, requestArray) {
        const requests = Array.isArray(requestArray) ? requestArray : [requestArray];
        return this._readWithPacketLimit(address, sadr, this._mayExceedReducedPacket(requests), (maxApdu) => this._sendReadPropertyMultiple(address, sadr, requests, maxApdu));
    }
    _sendReadPropertyMultiple(address, sadr, requests, maxApdu) {
        this._debug("readPropertyMultiple", "Request start", {
            status: "pending",
            address,
            SADR: sadr,
            requestCount: requests.length,
            requests: requests.map(({ objectId, properties }) => ({ objectId, propertyIds: properties.map(({ id }) => id) })),
        });
        return new Promise((resolve, reject) => __awaiter(this, void 0, void 0, function* () {
            try {
                const client = this.getClient();
                if (sadr && typeof sadr == "object")
                    sadr = Object.keys(sadr).length === 0 ? null : sadr;
                const onResponse = (err, data) => {
                    var _a;
                    if (err) {
                        this._debug("readPropertyMultiple", "Request complete", { status: "error", address, error: err.message || err });
                        reject(err);
                        return;
                    }
                    this._debug("readPropertyMultiple", "Request complete", {
                        status: "success",
                        address,
                        objectsRetrieved: ((_a = data === null || data === void 0 ? void 0 : data.values) === null || _a === void 0 ? void 0 : _a.length) || 0,
                        values: this._summarizeReadPropertyMultipleResponse(data),
                    });
                    resolve(data);
                };
                if (maxApdu === undefined)
                    client.readPropertyMultiple(address, sadr, requests, onResponse);
                else
                    client.readPropertyMultiple(address, sadr, requests, { maxApdu }, onResponse);
            }
            catch (error) {
                this._debug("readPropertyMultiple", "Request complete", { status: "error", address, error });
                reject(error);
            }
        }));
    }
    readProperty(address, sadr, objectId, propertyId, clientOptions) {
        return __awaiter(this, void 0, void 0, function* () {
            // taille imposée par l'appelant : respectée telle quelle
            if ((clientOptions === null || clientOptions === void 0 ? void 0 : clientOptions.maxApdu) !== undefined)
                return this._sendReadProperty(address, sadr, objectId, propertyId, clientOptions);
            const mayBeLarge = (clientOptions === null || clientOptions === void 0 ? void 0 : clientOptions.arrayIndex) === undefined && this._mayExceedReducedPacket([{ objectId, properties: [{ id: propertyId }] }]);
            return this._readWithPacketLimit(address, sadr, mayBeLarge, (maxApdu) => this._sendReadProperty(address, sadr, objectId, propertyId, maxApdu === undefined ? clientOptions : Object.assign(Object.assign({}, clientOptions), { maxApdu })));
        });
    }
    _sendReadProperty(address, sadr, objectId, propertyId, clientOptions) {
        return __awaiter(this, void 0, void 0, function* () {
            this._debug("readProperty", "Request start", { status: "pending", address, SADR: sadr, objectId, propertyId, options: clientOptions });
            const client = this.getClient();
            const options = clientOptions || {};
            if (sadr && typeof sadr == "object")
                sadr = Object.keys(sadr).length === 0 ? null : sadr;
            return new Promise((resolve, reject) => {
                client.readProperty(address, sadr, objectId, propertyId, options, (err, data) => {
                    if (err) {
                        this._debug("readProperty", "Request complete", { status: "error", address, objectId, propertyId, error: err.message || err });
                        return reject(err);
                    }
                    this._debug("readProperty", "Request complete", {
                        status: "success",
                        address,
                        objectId,
                        propertyId,
                        values: this._summarizeReadPropertyResponse(data),
                    });
                    resolve(data);
                });
            });
        });
    }
    deviceIsAvailable(device) {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                yield this.readProperty(device.address, device.SADR, { instance: device.deviceId, type: 8 }, GlobalVariables_1.PropertyIds.PROP_OBJECT_NAME);
                this._debug("deviceIsAvailable", "Device is available", { address: device.address, deviceId: device.deviceId });
                return true;
            }
            catch (error) {
                this._debug("deviceIsAvailable", "Device is unavailable", { address: device.address, deviceId: device.deviceId, error });
                return false;
            }
        });
    }
    ////////////////////////////////////////////////////////////////
    ////                  GET ALL BACNET OBJECT LIST              //
    ////////////////////////////////////////////////////////////////
    _getDeviceObjectList(device_1, SENSOR_TYPES_1) {
        return __awaiter(this, arguments, void 0, function* (device, SENSOR_TYPES, getListUsingFragment = false) {
            (0, requestContext_1.reportProgress)({ stage: "objectList" });
            const deviceIsAvailable = yield this.deviceIsAvailable(device);
            if (!deviceIsAvailable)
                throw new Error("Device is not available");
            const objectId = { type: GlobalVariables_1.ObjectTypes.OBJECT_DEVICE, instance: device.deviceId };
            let values;
            const deviceAddress = this._getRequiredDeviceAddress(device);
            const deviceAcceptSegmentation = yield this.deviceAcceptSegmentation(device);
            try {
                (0, requestContext_1.throwIfCancelled)();
                if (getListUsingFragment)
                    throw new Error("reason:4"); // Force to use fragment method;
                values = yield this._readDeviceObjectList(device, objectId, deviceAddress, deviceAcceptSegmentation);
            }
            catch (error) {
                if ((error === null || error === void 0 ? void 0 : error.name) === "RequestCancelledError")
                    throw error;
                values = yield this._recoverDeviceObjectListFromError(error, device, objectId, deviceAddress, deviceAcceptSegmentation);
            }
            // If values is still undefined or empty after trying both methods, throw an error
            if (typeof values === "undefined" || !(values === null || values === void 0 ? void 0 : values.length))
                throw new Error("No values found");
            const types = (SENSOR_TYPES || []).map(Number);
            return values.filter((item) => (item === null || item === void 0 ? void 0 : item.value) && typeof item.value === "object" && types.indexOf(Number(item.value.type)) !== -1);
        });
    }
    /**
     * Lecture de Object_List élément par élément (automates sans segmentation, listes trop longues).
     *
     * Avant : boucle `while (!finish)` arrêtée uniquement par une erreur de l'automate. Un automate qui
     * répond à un index hors limites par une liste vide ou en répétant le dernier élément faisait tourner
     * la lecture indéfiniment (et l'organ attendait 5 min une réponse qui ne venait jamais).
     *
     * Maintenant : l'index 0 donne la longueur N (norme BACnet), puis on lit exactement 1..N, chaque
     * élément avec une nouvelle tentative. Si la longueur est illisible, repli sur l'ancienne méthode
     * mais bornée : arrêt sur erreur, réponse vide, élément répété ou borne de sécurité atteinte.
     * La progression est remontée à l'organ et la lecture s'interrompt si la requête est annulée.
     */
    getItemListByFragment(device, objectId) {
        return __awaiter(this, void 0, void 0, function* () {
            const deviceAddress = this._getRequiredDeviceAddress(device);
            const length = yield this._readObjectListLength(device, deviceAddress, objectId);
            if (length !== undefined)
                return this._readObjectListByIndex(device, deviceAddress, objectId, length);
            return this._readObjectListUntilEnd(device, deviceAddress, objectId);
        });
    }
    _readObjectListLength(device, deviceAddress, objectId) {
        return __awaiter(this, void 0, void 0, function* () {
            var _a, _b;
            try {
                (0, requestContext_1.throwIfCancelled)();
                const data = yield this.readProperty(deviceAddress, device.SADR, objectId, GlobalVariables_1.PropertyIds.PROP_OBJECT_LIST, { arrayIndex: 0 });
                const raw = (_b = (_a = data === null || data === void 0 ? void 0 : data.values) === null || _a === void 0 ? void 0 : _a[0]) === null || _b === void 0 ? void 0 : _b.value;
                const length = typeof raw === "object" && raw !== null ? Number(raw.value) : Number(raw);
                if (Number.isInteger(length) && length >= 0 && length <= this._MAX_OBJECT_LIST_ITEMS)
                    return length;
                this._debug("getItemListByFragment", "Unexpected Object_List length, falling back to bounded iteration", { address: deviceAddress, raw });
            }
            catch (error) {
                if ((error === null || error === void 0 ? void 0 : error.name) === "RequestCancelledError")
                    throw error;
                this._debug("getItemListByFragment", "Object_List length unreadable, falling back to bounded iteration", { address: deviceAddress, error: error === null || error === void 0 ? void 0 : error.message });
            }
            return undefined;
        });
    }
    _readObjectListItem(device, deviceAddress, objectId, index) {
        return __awaiter(this, void 0, void 0, function* () {
            const data = yield this.readProperty(deviceAddress, device.SADR, objectId, GlobalVariables_1.PropertyIds.PROP_OBJECT_LIST, { arrayIndex: index });
            return Array.isArray(data === null || data === void 0 ? void 0 : data.values) ? data.values : [];
        });
    }
    /**
     * Lit plusieurs éléments d'Object_List en une requête (ReadPropertyMultiple avec index). Rend les éléments par
     * index ; ceux que l'automate n'a pas donnés sont absents. Rejette si la réponse n'est pas celle demandée.
     */
    _readObjectListBatch(device, deviceAddress, objectId, from, to) {
        return __awaiter(this, void 0, void 0, function* () {
            var _a, _b;
            const properties = Array.from({ length: to - from + 1 }, (_, i) => ({ id: GlobalVariables_1.PropertyIds.PROP_OBJECT_LIST, index: from + i }));
            const data = yield this.readPropertyMultiple(deviceAddress, device.SADR, [{ objectId, properties }]);
            const items = new Map();
            for (const property of ((_b = (_a = data === null || data === void 0 ? void 0 : data.values) === null || _a === void 0 ? void 0 : _a[0]) === null || _b === void 0 ? void 0 : _b.values) || []) {
                const [item, ...others] = property.value || [];
                // un index ignoré par l'automate (liste entière, autre élément) fausserait la liste
                if (others.length || !(property.index >= from && property.index <= to))
                    throw new Error("Object_List: unexpected answer to an indexed ReadPropertyMultiple");
                if ((item === null || item === void 0 ? void 0 : item.value) && typeof item.value === "object" && item.value.instance !== undefined)
                    items.set(property.index, item);
            }
            if (!items.size)
                throw new Error("Object_List: no item in the indexed ReadPropertyMultiple answer");
            return items;
        });
    }
    _readObjectListByIndex(device, deviceAddress, objectId, length) {
        return __awaiter(this, void 0, void 0, function* () {
            const items = [];
            let failed = 0;
            let consecutiveFailures = 0;
            const batches = (yield this.deviceSupportsRpm(device)) ? [...this._OBJECT_LIST_BATCHES] : [1];
            for (let from = 1; from <= length;) {
                (0, requestContext_1.throwIfCancelled)();
                const to = Math.min(length, from + batches[0] - 1);
                let batch = new Map();
                if (batches[0] > 1) {
                    try {
                        batch = yield this._readObjectListBatch(device, deviceAddress, objectId, from, to);
                    }
                    catch (error) {
                        if (isFatalReadError(error))
                            throw error;
                        this._debug("getItemListByFragment", "Object_List batch refused, asking for fewer items", { address: deviceAddress, size: batches[0], error: error === null || error === void 0 ? void 0 : error.message });
                        batches.shift();
                        continue;
                    }
                }
                // éléments absents du lot (ou lecture élément par élément) : une nouvelle tentative chacun
                for (let index = from; index <= to; index++) {
                    if (batch.has(index)) {
                        items.push(batch.get(index));
                        consecutiveFailures = 0;
                        continue;
                    }
                    (0, requestContext_1.throwIfCancelled)();
                    let values;
                    for (let attempt = 0; attempt < 2 && values === undefined; attempt++) {
                        try {
                            values = yield this._readObjectListItem(device, deviceAddress, objectId, index);
                        }
                        catch (error) {
                            if ((error === null || error === void 0 ? void 0 : error.name) === "RequestCancelledError")
                                throw error;
                            if (attempt === 1)
                                failed++;
                        }
                    }
                    if (values) {
                        items.push(...values);
                        consecutiveFailures = 0;
                    }
                    else
                        consecutiveFailures = yield this._checkDeviceAfterFailures(device, ++consecutiveFailures, this._LOST_DEVICE_LIST_ITEMS, "Object_List");
                    (0, requestContext_1.reportProgress)({ stage: "objectList", done: index, total: length, failed: values === undefined });
                }
                if (batch.has(to))
                    (0, requestContext_1.reportProgress)({ stage: "objectList", done: to, total: length });
                from = to + 1;
            }
            if (length > 0 && failed / length > this._MAX_FRAGMENT_FAILURE_RATIO) {
                throw new Error(`Object_List: ${failed}/${length} items unreadable`);
            }
            if (failed)
                this._debug("getItemListByFragment", "Some Object_List items were unreadable", { address: deviceAddress, failed, length });
            return this._dedupeObjectList(items);
        });
    }
    _readObjectListUntilEnd(device, deviceAddress, objectId) {
        return __awaiter(this, void 0, void 0, function* () {
            const items = [];
            let previousKey = "";
            for (let index = 1; index <= this._MAX_OBJECT_LIST_ITEMS; index++) {
                (0, requestContext_1.throwIfCancelled)();
                let values;
                try {
                    values = yield this._readObjectListItem(device, deviceAddress, objectId, index);
                }
                catch (error) {
                    if ((error === null || error === void 0 ? void 0 : error.name) === "RequestCancelledError")
                        throw error;
                    if (items.length === 0)
                        throw error;
                    break; // la plupart des automates répondent par une erreur après le dernier élément
                }
                if (values.length === 0)
                    break; // réponse vide : fin de liste
                const key = JSON.stringify(values.map((v) => v === null || v === void 0 ? void 0 : v.value));
                if (key === previousKey)
                    break; // automate qui répète le dernier élément
                previousKey = key;
                items.push(...values);
                (0, requestContext_1.reportProgress)({ stage: "objectList", done: index });
            }
            return this._dedupeObjectList(items);
        });
    }
    _dedupeObjectList(items) {
        const seen = new Set();
        return items.filter((item) => {
            const value = item === null || item === void 0 ? void 0 : item.value;
            if (!value || typeof value !== "object")
                return false;
            const key = `${value.type}:${value.instance}`;
            if (seen.has(key))
                return false;
            seen.add(key);
            return true;
        });
    }
    ////////////////////////////////////////////////////////////////
    ////                  GET OBJECT DETAIL                       //
    ////////////////////////////////////////////////////////////////
    _getObjectDetail(device, objects) {
        return __awaiter(this, void 0, void 0, function* () {
            const deviceIsAvailable = yield this.deviceIsAvailable(device);
            if (!deviceIsAvailable)
                throw new Error("Device is not available");
            let objectLists = [...objects];
            let objectListDetails = [];
            const useRpm = yield this.deviceSupportsRpm(device);
            if (useRpm) {
                objectLists = lodash.chunk(objects, 10);
            }
            const total = objects.length;
            let done = 0;
            (0, requestContext_1.reportProgress)({ stage: "objectDetail", done, total });
            // échecs de suite : un paquet (ou un objet) illisible est sauté, mais un automate perdu arrête la lecture
            let consecutiveFailures = 0;
            const threshold = this._LOST_DEVICE_DETAIL_STEPS;
            while (objectLists.length > 0) {
                (0, requestContext_1.throwIfCancelled)();
                const object = objectLists.shift();
                done += Array.isArray(object) ? object.length : 1;
                let ok = false;
                if (object) {
                    try {
                        // disponibilité déjà vérifiée ci-dessus : on n'ajoute plus un ReadProperty par paquet / par objet
                        const res = useRpm ? yield this._getObjectDetailWithReadPropertyMultiple(device, object, true) : yield this._getObjectDetailWithReadProperty(device, object, true);
                        objectListDetails.push(res);
                        ok = true;
                    }
                    catch (err) {
                        if (isFatalReadError(err))
                            throw err;
                        if (useRpm) {
                            try {
                                // avant : un paquet entièrement illisible faisait échouer toute la lecture
                                const itemsFound = yield this._retryGetObjectDetailWithReadProperty(object, device);
                                if (itemsFound.length > 0)
                                    objectListDetails.push(itemsFound);
                                ok = true;
                            }
                            catch (retryError) {
                                if (isFatalReadError(retryError))
                                    throw retryError;
                            }
                        }
                    }
                }
                if (ok)
                    consecutiveFailures = 0;
                else
                    consecutiveFailures = yield this._checkDeviceAfterFailures(device, ++consecutiveFailures, threshold, "object detail");
                // un pas en échec signale la progression sans repousser l'échéance de la requête
                (0, requestContext_1.reportProgress)({ stage: "objectDetail", done, total, failed: !ok });
            }
            if (useRpm)
                objectListDetails = lodash.flattenDeep(objectListDetails);
            return this._completeMissingNames(device, objects, objectListDetails);
        });
    }
    ////////////////////////////////////////////////////////////////
    ////                  GET POINT STATUS                        //
    ////////////////////////////////////////////////////////////////
    /**
     * État réel des objets : Status_Flags (alarme, défaut, forcé localement, hors service) et Reliability.
     * `texts` : lit aussi les libellés des états (State_Text, Active_Text, Inactive_Text).
     * `values` : lit aussi Present_Value, dans la même requête.
     * Une propriété absente de l'objet n'est pas une erreur : elle est simplement omise.
     */
    getPointStatus(device_1, objects_1) {
        return __awaiter(this, arguments, void 0, function* (device, objects, options = {}) {
            const address = this._getRequiredDeviceAddress(device);
            const useRpm = yield this.deviceSupportsRpm(device);
            const results = [];
            const chunks = lodash.chunk(objects, useRpm ? 10 : 1);
            let consecutiveFailures = 0;
            let done = 0;
            for (const chunk of chunks) {
                (0, requestContext_1.throwIfCancelled)();
                let read;
                if (useRpm) {
                    try {
                        read = yield this._readPointStatusRpm(address, device.SADR, chunk, options);
                    }
                    catch (error) {
                        if (isFatalReadError(error))
                            throw error;
                    }
                }
                // RPM absent ou refusé pour ce paquet (réponse trop longue…) : propriété par propriété
                if (!read) {
                    read = [];
                    for (const object of chunk) {
                        (0, requestContext_1.throwIfCancelled)();
                        const status = yield this._readPointStatusRp(address, device.SADR, object, options);
                        read.push(status);
                        if (!status.error)
                            consecutiveFailures = 0;
                        else
                            consecutiveFailures = yield this._checkDeviceAfterFailures(device, ++consecutiveFailures, 2, "point status");
                    }
                }
                else
                    consecutiveFailures = 0;
                results.push(...read);
                done += chunk.length;
                (0, requestContext_1.reportProgress)({ stage: "pointStatus", done, total: objects.length });
            }
            return results;
        });
    }
    _statusProperties(type, { texts, values }) {
        const ids = [GlobalVariables_1.PropertyIds.PROP_STATUS_FLAGS, GlobalVariables_1.PropertyIds.PROP_RELIABILITY];
        if (values)
            ids.push(GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE);
        if (!texts)
            return ids;
        if ([3, 4, 5].includes(Number(type)))
            ids.push(GlobalVariables_1.PropertyIds.PROP_ACTIVE_TEXT, GlobalVariables_1.PropertyIds.PROP_INACTIVE_TEXT);
        if ([13, 14, 19].includes(Number(type)))
            ids.push(GlobalVariables_1.PropertyIds.PROP_STATE_TEXT);
        return ids;
    }
    _readPointStatusRpm(address, sadr, objects, options) {
        return __awaiter(this, void 0, void 0, function* () {
            const request = objects.map(({ type, instance }) => ({ objectId: { type, instance }, properties: this._statusProperties(type, options).map((id) => ({ id })) }));
            const data = yield this.readPropertyMultiple(address, sadr, request);
            const byKey = new Map(((data === null || data === void 0 ? void 0 : data.values) || []).map((el) => [`${el.objectId.type}:${el.objectId.instance}`, el]));
            return objects.map((object) => {
                const status = { type: Number(object.type), instance: Number(object.instance) };
                const found = byKey.get(`${object.type}:${object.instance}`);
                let readable = 0;
                for (const property of (found === null || found === void 0 ? void 0 : found.values) || [])
                    if (this._setStatusProperty(status, property.id, property.value))
                        readable++;
                if (!readable)
                    status.error = "aucune propriété d'état lisible";
                return status;
            });
        });
    }
    _readPointStatusRp(address, sadr, object, options) {
        return __awaiter(this, void 0, void 0, function* () {
            const status = { type: Number(object.type), instance: Number(object.instance) };
            let readable = 0;
            let firstError = "";
            for (const id of this._statusProperties(object.type, options)) {
                try {
                    const data = yield this.readProperty(address, sadr, { type: object.type, instance: object.instance }, id);
                    if (this._setStatusProperty(status, id, data === null || data === void 0 ? void 0 : data.values))
                        readable++;
                }
                catch (error) {
                    if (isFatalReadError(error))
                        throw error;
                    firstError = firstError || (error === null || error === void 0 ? void 0 : error.message) || String(error);
                    if (/ERR_TIMEOUT/i.test(firstError))
                        break; // objet ou automate muet : inutile d'attendre chaque propriété
                }
            }
            if (!readable)
                status.error = firstError || "aucune propriété d'état lisible";
            return status;
        });
    }
    /** range une propriété lue dans `status` ; false si elle est absente ou en erreur */
    _setStatusProperty(status, id, raw) {
        var _a;
        const values = Array.isArray(raw) ? raw : [];
        const ERROR_TAG = 105; // erreur d'une propriété dans une réponse ReadPropertyMultiple
        if (values.length === 0 || values.some((v) => { var _a, _b; return (v === null || v === void 0 ? void 0 : v.type) === ERROR_TAG || ((_a = v === null || v === void 0 ? void 0 : v.value) === null || _a === void 0 ? void 0 : _a.errorClass) !== undefined || ((_b = v === null || v === void 0 ? void 0 : v.value) === null || _b === void 0 ? void 0 : _b.type) === "BacnetError"; }))
            return false;
        const value = (_a = values[0]) === null || _a === void 0 ? void 0 : _a.value;
        switch (Number(id)) {
            case GlobalVariables_1.PropertyIds.PROP_STATUS_FLAGS: {
                const byte = Array.isArray(value === null || value === void 0 ? void 0 : value.value) ? value.value[0] : undefined;
                if (typeof byte !== "number")
                    return false;
                status.flags = { inAlarm: !!(byte & 1), fault: !!(byte & 2), overridden: !!(byte & 4), outOfService: !!(byte & 8) };
                return true;
            }
            case GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE:
                if (value === undefined || value === null)
                    return false;
                status.value = this._formatCurrentValue(this._getObjValue(values), status.type);
                return true;
            case GlobalVariables_1.PropertyIds.PROP_RELIABILITY:
                if (typeof value !== "number")
                    return false;
                status.reliability = value;
                return true;
            case GlobalVariables_1.PropertyIds.PROP_ACTIVE_TEXT:
                status.activeText = String(value !== null && value !== void 0 ? value : "");
                return true;
            case GlobalVariables_1.PropertyIds.PROP_INACTIVE_TEXT:
                status.inactiveText = String(value !== null && value !== void 0 ? value : "");
                return true;
            case GlobalVariables_1.PropertyIds.PROP_STATE_TEXT:
                status.stateText = values.map((v) => { var _a; return String((_a = v === null || v === void 0 ? void 0 : v.value) !== null && _a !== void 0 ? _a : ""); });
                return true;
            default:
                return false;
        }
    }
    /** Rend le compteur d'échecs : remis à zéro si l'automate répond encore, sinon la lecture s'arrête. */
    _checkDeviceAfterFailures(device, failures, threshold, stage) {
        return __awaiter(this, void 0, void 0, function* () {
            if (failures < threshold)
                return failures;
            (0, requestContext_1.throwIfCancelled)();
            if (yield this.deviceIsAvailable(device))
                return 0;
            throw new DeviceLostError(`Device is not available (${stage} stopped after ${failures} consecutive failure(s))`);
        });
    }
    _retryGetObjectDetailWithReadProperty(items, device) {
        return __awaiter(this, void 0, void 0, function* () {
            const itemsFound = [];
            let totalFailedCount = 0;
            for (const item of items) {
                (0, requestContext_1.throwIfCancelled)();
                try {
                    const res = yield this._getObjectDetailWithReadProperty(device, item, true);
                    if (res)
                        itemsFound.push(res);
                }
                catch (error) {
                    totalFailedCount++;
                    // paquet en échec puis premier objet aussi : l'automate a peut-être disparu, inutile de tenter les 9 autres
                    if (totalFailedCount === 1 && itemsFound.length === 0)
                        yield this._checkDeviceAfterFailures(device, 1, 1, "object detail");
                }
            }
            if (totalFailedCount === items.length)
                throw new Error("Failed to get details for all items");
            return itemsFound;
        });
    }
    _getObjectDetailWithReadPropertyMultiple(device_1, objects_1) {
        return __awaiter(this, arguments, void 0, function* (device, objects, skipAvailabilityCheck = false) {
            try {
                const deviceAddress = this._getRequiredDeviceAddress(device);
                if (!skipAvailabilityCheck) {
                    const deviceIsAvailable = yield this.deviceIsAvailable(device);
                    if (!deviceIsAvailable)
                        throw new Error("Device is not available");
                }
                const requestArray = objects.map((el) => ({
                    objectId: JSON.parse(JSON.stringify(el)),
                    properties: [{ id: GlobalVariables_1.PropertyIds.PROP_OBJECT_NAME }, { id: GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE }, { id: GlobalVariables_1.PropertyIds.PROP_DESCRIPTION }, { id: GlobalVariables_1.PropertyIds.PROP_OBJECT_TYPE }, { id: GlobalVariables_1.PropertyIds.PROP_UNITS }, { id: GlobalVariables_1.PropertyIds.PROP_MAX_PRES_VALUE }, { id: GlobalVariables_1.PropertyIds.PROP_MIN_PRES_VALUE }, { id: GlobalVariables_1.PropertyIds.PROP_BIT_TEXT }],
                }));
                const data = yield this.readPropertyMultiple(deviceAddress, device.SADR, requestArray);
                return data.values.map((el) => {
                    const { objectId } = el;
                    const itemInfo = this._buildObjectDetailBaseInfo(device, objectId);
                    const formated = this._formatProperty(el);
                    for (let key in formated) {
                        itemInfo[key] = formated[key];
                    }
                    return itemInfo;
                });
            }
            catch (error) {
                throw error;
            }
        });
    }
    _getObjectDetailWithReadProperty(device_1, objectId_1) {
        return __awaiter(this, arguments, void 0, function* (device, objectId, skipAvailabilityCheck = false) {
            const deviceAddress = this._getRequiredDeviceAddress(device);
            if (!skipAvailabilityCheck) {
                const deviceIsAvailable = yield this.deviceIsAvailable(device);
                if (!deviceIsAvailable)
                    throw new Error("Device is not available");
            }
            const properties = [GlobalVariables_1.PropertyIds.PROP_OBJECT_NAME, GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE, GlobalVariables_1.PropertyIds.PROP_DESCRIPTION, GlobalVariables_1.PropertyIds.PROP_OBJECT_TYPE, GlobalVariables_1.PropertyIds.PROP_UNITS, GlobalVariables_1.PropertyIds.PROP_MAX_PRES_VALUE, GlobalVariables_1.PropertyIds.PROP_MIN_PRES_VALUE, GlobalVariables_1.PropertyIds.PROP_BIT_TEXT];
            const propertiesLength = properties.length;
            const itemInfo = this._buildObjectDetailBaseInfo(device, objectId);
            const failedCount = yield this._readObjectPropertiesSequentially(deviceAddress, device.SADR, objectId, properties, itemInfo);
            if (failedCount === propertiesLength)
                throw new Error("failed to get object details");
            return itemInfo;
        });
    }
    _hasName(detail) {
        const name = detail === null || detail === void 0 ? void 0 : detail.object_name;
        return (typeof name === "string" || typeof name === "number") && String(name).trim() !== "";
    }
    /**
     * Relit les objets absents de la réponse ou revenus sans nom : une lecture perdue faisait disparaître la variable.
     * Un objet dont l'automate ne donne toujours pas le nom est rendu tel quel. Ne fait jamais échouer la lecture
     * (hors annulation) ; s'arrête si l'automate ne répond plus.
     */
    _completeMissingNames(device, objects, details) {
        return __awaiter(this, void 0, void 0, function* () {
            const keyOf = (type, instance) => `${type}:${instance}`;
            const found = new Map(details.map((detail) => [keyOf(detail.typeId, detail.instance), detail]));
            const missing = objects.filter(({ type, instance }) => !this._hasName(found.get(keyOf(type, instance))));
            if (missing.length === 0)
                return details;
            const address = this._getRequiredDeviceAddress(device);
            let timeouts = 0;
            let recovered = 0;
            for (let i = 0; i < missing.length && timeouts < this._MAX_NAME_TIMEOUTS; i++) {
                (0, requestContext_1.throwIfCancelled)();
                const { type, instance } = missing[i];
                const objectId = { type, instance };
                let ok = false;
                try {
                    // le nom d'abord : inutile de demander les autres propriétés d'un objet muet
                    const read = yield this._getPropertyValue(address, device.SADR, objectId, GlobalVariables_1.PropertyIds.PROP_OBJECT_NAME);
                    timeouts = 0;
                    if (this._hasName(read)) {
                        let detail = found.get(keyOf(type, instance));
                        if (!detail) {
                            detail = yield this._getObjectDetailWithReadProperty(device, objectId, true);
                            details.push(detail);
                        }
                        detail.object_name = read.object_name;
                        recovered++;
                        ok = true;
                    }
                }
                catch (error) {
                    if (isFatalReadError(error))
                        throw error;
                    if (/ERR_TIMEOUT/i.test((error === null || error === void 0 ? void 0 : error.message) || ""))
                        timeouts++;
                }
                (0, requestContext_1.reportProgress)({ stage: "objectDetail", done: objects.length, total: objects.length, failed: !ok });
            }
            console.log(`[_getObjectDetail] [${device.address} #${device.deviceId}] ${missing.length} object(s) without name read again: ${recovered} recovered`);
            return details;
        });
    }
    _capabilityKey(kind, device) {
        return `${kind}|${device.address}|${device.deviceId}|${JSON.stringify(device.SADR || "")}`;
    }
    _getCachedCapability(kind, device) {
        const cached = this._capabilityCache.get(this._capabilityKey(kind, device));
        if (cached && Date.now() - cached.at < this._CAPABILITY_TTL_MS)
            return cached.value;
        return undefined;
    }
    _setCachedCapability(kind, device, value) {
        this._capabilityCache.set(this._capabilityKey(kind, device), { value, at: Date.now() });
        return value;
    }
    deviceAcceptSegmentation(device) {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                if (!isNaN(device.segmentation)) {
                    return [GlobalVariables_2.SEGMENTATIONS.SEGMENTATION_BOTH, GlobalVariables_2.SEGMENTATIONS.SEGMENTATION_TRANSMIT].indexOf(device.segmentation) !== -1;
                }
                // mise en cache : auparavant la propriété était relue à CHAQUE cycle de polling
                const cached = this._getCachedCapability("segmentation", device);
                if (cached !== undefined)
                    return cached;
                const objectId = { type: GlobalVariables_1.ObjectTypes.OBJECT_DEVICE, instance: device.deviceId };
                const propertyId = GlobalVariables_1.PropertyIds.PROP_SEGMENTATION_SUPPORTED;
                const formated = yield this._getPropertyValue(device.address, device.SADR, objectId, propertyId);
                const propertyName = this._getPropertyNameByCode(propertyId);
                if (formated && propertyName) {
                    const value = formated[propertyName];
                    return this._setCachedCapability("segmentation", device, [GlobalVariables_2.SEGMENTATIONS.SEGMENTATION_BOTH, GlobalVariables_2.SEGMENTATIONS.SEGMENTATION_TRANSMIT].indexOf(value) !== -1);
                }
                return false;
            }
            catch (error) {
                return false;
            }
        });
    }
    /**
     * Support de ReadPropertyMultiple, lu dans Protocol_Services_Supported (bit 14).
     * Auparavant le choix RPM / RP reposait sur la segmentation, qui n'a rien à voir :
     * un automate sans segmentation peut supporter RPM (et inversement).
     * Repli sur l'ancienne heuristique si la propriété est illisible.
     */
    deviceSupportsRpm(device) {
        return __awaiter(this, void 0, void 0, function* () {
            var _a, _b;
            const cached = this._getCachedCapability("rpm", device);
            if (cached !== undefined)
                return cached;
            try {
                const objectId = { type: GlobalVariables_1.ObjectTypes.OBJECT_DEVICE, instance: device.deviceId };
                const data = yield this.readProperty(device.address, device.SADR, objectId, GlobalVariables_1.PropertyIds.PROP_PROTOCOL_SERVICES_SUPPORTED);
                const bits = (_b = (_a = data === null || data === void 0 ? void 0 : data.values) === null || _a === void 0 ? void 0 : _a[0]) === null || _b === void 0 ? void 0 : _b.value;
                if (bits && Array.isArray(bits.value)) {
                    const RPM_BIT = 14; // ServicesSupported.READ_PROPERTY_MULTIPLE
                    const supported = ((bits.value[RPM_BIT >> 3] || 0) & (1 << (RPM_BIT & 7))) !== 0;
                    return this._setCachedCapability("rpm", device, supported);
                }
            }
            catch (error) {
                this._debug("deviceSupportsRpm", "Protocol_Services_Supported unreadable, falling back to segmentation", { address: device.address, deviceId: device.deviceId });
            }
            // repli non mis en cache : la segmentation a son propre cache (et une nouvelle lecture des services sera tentée)
            return this.deviceAcceptSegmentation(device);
        });
    }
    _getChildrenNewValue(device, children) {
        return __awaiter(this, void 0, void 0, function* () {
            const useRpm = yield this.deviceSupportsRpm(device);
            if (useRpm)
                return this.getChildrenNewValueWithReadPropertyMultiple(device, children);
            return this.getChildrenNewValueWithReadProperty(device, children);
        });
    }
    _getChildrenNewValueWithMetrics(device, children) {
        return __awaiter(this, void 0, void 0, function* () {
            const tracker = {
                requestedKeys: new Set(children.map((child) => this._readObjectKey(child))),
                firstAttemptSuccessKeys: new Set(),
                finalSuccessKeys: new Set(),
                finalErrorByKey: new Map(),
                retries: 0,
                errorsByCategory: { bacnetError: 0, reject: 0, abort: 0, timeout: 0, localError: 0 },
                successfulRequestDurationsMs: [],
            };
            let values;
            let errorMessage;
            try {
                const useRpm = yield this.deviceSupportsRpm(device);
                values = useRpm ? yield this.getChildrenNewValueWithReadPropertyMultiple(device, children, tracker) : yield this.getChildrenNewValueWithReadProperty(device, children, tracker);
            }
            catch (error) {
                errorMessage = error instanceof Error ? error.message : String(error);
            }
            for (const key of tracker.requestedKeys) {
                if (tracker.finalSuccessKeys.has(key)) {
                    tracker.finalErrorByKey.delete(key);
                }
                else if (!tracker.finalErrorByKey.has(key)) {
                    tracker.finalErrorByKey.set(key, "localError");
                    tracker.errorsByCategory.localError++;
                }
            }
            return Object.assign({ values, telemetry: {
                    requestedPoints: children.length,
                    firstAttemptSuccesses: tracker.firstAttemptSuccessKeys.size,
                    finalSuccesses: tracker.finalSuccessKeys.size,
                    retries: tracker.retries,
                    timedOutPoints: Array.from(tracker.finalErrorByKey.values()).filter((category) => category === "timeout").length,
                    errorsByCategory: tracker.errorsByCategory,
                    successfulRequestDurationsMs: tracker.successfulRequestDurationsMs,
                } }, (errorMessage && { error: errorMessage }));
        });
    }
    _readObjectKey(object) {
        return `${object.type}_${object.instance}`;
    }
    _classifyReadError(error) {
        const value = error;
        const message = [value === null || value === void 0 ? void 0 : value.name, value === null || value === void 0 ? void 0 : value.message, value === null || value === void 0 ? void 0 : value.code, value === null || value === void 0 ? void 0 : value.errorClass, value === null || value === void 0 ? void 0 : value.errorCode, value === null || value === void 0 ? void 0 : value.errClass, value === null || value === void 0 ? void 0 : value.errCode]
            .filter((part) => typeof part !== "undefined" && part !== null)
            .join(" ")
            .toLowerCase();
        if (/err_?timeout|timeout/.test(message))
            return "timeout";
        if (/\breject\b|reject[-_ ]?pdu/.test(message))
            return "reject";
        if (/\babort\b|abort[-_ ]?pdu/.test(message))
            return "abort";
        if ((value === null || value === void 0 ? void 0 : value.errorClass) || (value === null || value === void 0 ? void 0 : value.errorCode) || (value === null || value === void 0 ? void 0 : value.errClass) || (value === null || value === void 0 ? void 0 : value.errCode) || /bacnet error|error class|error code/.test(message))
            return "bacnetError";
        return "localError";
    }
    _recordReadSuccess(tracker, objects, startedAt, firstAttempt) {
        if (!tracker || objects.length === 0)
            return;
        tracker.successfulRequestDurationsMs.push(Math.max(0, node_perf_hooks_1.performance.now() - startedAt));
        for (const object of objects) {
            const key = this._readObjectKey(object);
            tracker.finalSuccessKeys.add(key);
            tracker.finalErrorByKey.delete(key);
            if (firstAttempt)
                tracker.firstAttemptSuccessKeys.add(key);
        }
    }
    _isBacnetErrorValue(value) {
        if (Array.isArray(value))
            return value.some((entry) => this._isBacnetErrorValue(entry));
        return !!value && typeof value === "object" && typeof value.errorClass !== "undefined" && typeof value.errorCode !== "undefined";
    }
    _recordReadError(tracker, objects, error) {
        if (!tracker)
            return;
        const category = this._classifyReadError(error);
        tracker.errorsByCategory[category]++;
        for (const object of objects)
            tracker.finalErrorByKey.set(this._readObjectKey(object), category);
    }
    getChildrenNewValueWithReadPropertyMultiple(device, children, tracker) {
        return __awaiter(this, void 0, void 0, function* () {
            var _a;
            try {
                const requestArray = children.map((el) => ({ objectId: el, properties: [{ id: GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE }] }));
                const list_chunked = lodash.chunk(requestArray, 50);
                const deviceAddress = this._getRequiredDeviceAddress(device);
                const res = [];
                while (list_chunked.length > 0) {
                    const arr = list_chunked.pop();
                    if (!arr)
                        continue;
                    const startedAt = node_perf_hooks_1.performance.now();
                    let data;
                    let dataFormated;
                    try {
                        data = yield this.readPropertyMultiple(deviceAddress, device.SADR, arr);
                        dataFormated = data.values.map((el) => {
                            const value = this._getObjValue(el.values[0].value);
                            return {
                                id: el.objectId.instance,
                                type: el.objectId.type,
                                currentValue: this._formatCurrentValue(value, el.objectId.type),
                            };
                        });
                        const successfulObjects = data.values.filter((el) => { var _a; return !this._isBacnetErrorValue((_a = el.values[0]) === null || _a === void 0 ? void 0 : _a.value); }).map((el) => el.objectId);
                        for (const el of data.values) {
                            if (this._isBacnetErrorValue((_a = el.values[0]) === null || _a === void 0 ? void 0 : _a.value))
                                this._recordReadError(tracker, [el.objectId], el.values[0].value);
                        }
                        this._recordReadSuccess(tracker, successfulObjects, startedAt, true);
                    }
                    catch (error) {
                        this._recordReadError(tracker, arr.map(({ objectId }) => objectId), error);
                        throw error;
                    }
                    res.push(dataFormated);
                }
                return lodash.flattenDeep(res);
            }
            catch (error) {
                const deviceIdAvailable = yield this.deviceIsAvailable(device);
                if (deviceIdAvailable) {
                    return this.getChildrenNewValueWithReadProperty(device, children, tracker, true);
                }
                throw error;
            }
        });
    }
    getChildrenNewValueWithReadProperty(device_1, children_1, tracker_1) {
        return __awaiter(this, arguments, void 0, function* (device, children, tracker, isRetry = false) {
            const successfulReadsByIndex = new Map();
            const deviceAddress = this._getRequiredDeviceAddress(device);
            const concurrency = Math.max(1, Math.min(this._POINT_READ_CONCURRENCY, children.length));
            let nextIndex = 0;
            let attemptedReads = 0;
            let rejectCount = 0;
            let timeoutCount = 0;
            let stopScheduling = false;
            let deviceCheckPromise = null;
            const evaluateDeviceAvailabilityAfterTimeout = () => __awaiter(this, void 0, void 0, function* () {
                if (stopScheduling || timeoutCount < this._TIMEOUTS_BEFORE_DEVICE_CHECK)
                    return;
                if (!deviceCheckPromise) {
                    deviceCheckPromise = this.deviceIsAvailable(device)
                        .then((available) => {
                        this._debug("getChildrenNewValueWithReadProperty", "Timeout threshold reached while reading points", {
                            address: device.address,
                            deviceId: device.deviceId,
                            timeouts: timeoutCount,
                            deviceAvailable: available,
                        });
                        if (!available)
                            stopScheduling = true;
                        return available;
                    })
                        .finally(() => {
                        deviceCheckPromise = null;
                    });
                }
                yield deviceCheckPromise;
            });
            const runWorker = () => __awaiter(this, void 0, void 0, function* () {
                var _a;
                while (!stopScheduling) {
                    const currentIndex = nextIndex;
                    nextIndex++;
                    if (currentIndex >= children.length)
                        return;
                    const sourceChild = children[currentIndex];
                    if (!sourceChild)
                        continue;
                    const child = Object.assign({}, sourceChild);
                    if (isRetry && tracker)
                        tracker.retries++;
                    attemptedReads++;
                    const startedAt = node_perf_hooks_1.performance.now();
                    try {
                        child.id = child.instance;
                        const data = yield this.readProperty(deviceAddress, device.SADR, child, GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE);
                        const value = (_a = data.values[0]) === null || _a === void 0 ? void 0 : _a.value;
                        child.currentValue = this._formatCurrentValue(this._getObjValue(value), child.type);
                        successfulReadsByIndex.set(currentIndex, child);
                        if (this._isBacnetErrorValue(value))
                            this._recordReadError(tracker, [child], value);
                        else
                            this._recordReadSuccess(tracker, [child], startedAt, !isRetry);
                    }
                    catch (error) {
                        this._recordReadError(tracker, [child], error);
                        rejectCount++;
                        if (this._classifyReadError(error) === "timeout") {
                            timeoutCount++;
                            yield evaluateDeviceAvailabilityAfterTimeout();
                        }
                    }
                }
            });
            yield Promise.all(Array.from({ length: concurrency }, () => runWorker()));
            if (deviceCheckPromise)
                yield deviceCheckPromise;
            const res = Array.from(successfulReadsByIndex.entries())
                .sort((first, second) => first[0] - second[0])
                .map(([, value]) => value);
            if (attemptedReads === 0 || (rejectCount === attemptedReads && res.length === 0))
                throw new Error("Failed to get values for all children");
            return res;
        });
    }
    /////////////////////////////////////////////////////////////////////
    ////                  PILOT BACNET                               ////
    /////////////////////////////////////////////////////////////////////
    writeProperty(request_1) {
        return __awaiter(this, arguments, void 0, function* (request, releasePriority = false) {
            this._debug("writeProperty", "Write request start", {
                status: "pending",
                address: request.address,
                deviceId: request.deviceId,
                requestId: request.id,
                objectId: request.objectId,
                propertyId: GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE,
                requestedValue: request.value,
                releasePriority,
            });
            const types = this._getPossibleDataTypes(request.objectId.type);
            let success = false;
            let data = null;
            let lastError = null;
            while (types.length > 0 && !success) {
                const type = types.shift();
                try {
                    if (typeof type === "undefined")
                        throw new Error("No more data types to try");
                    this._debug("writeProperty", "Trying BACnet application type", { typeCode: type, typeName: this._getApplicationTagName(type) });
                    data = yield this._writePropertyWithType(request, type);
                    success = true;
                    if (releasePriority)
                        yield this._releasePriority(request, type);
                }
                catch (error) {
                    this._debug("writeProperty", "Type attempt failed", error);
                    // un « type refusé » (Class:2 Code:9) des essais suivants ne doit pas masquer le vrai refus (lecture seule…)
                    const isTypeError = (e) => /Class:2\b.*Code:9\b/.test(String((e === null || e === void 0 ? void 0 : e.message) || e));
                    if (lastError === null || isTypeError(lastError))
                        lastError = error;
                }
            }
            if (!success) {
                const reason = lastError instanceof Error ? lastError.message : "unknown error";
                this._debug("writeProperty", "Write request complete", {
                    status: "error",
                    address: request.address,
                    deviceId: request.deviceId,
                    requestId: request.id,
                    objectId: request.objectId,
                    propertyId: GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE,
                    requestedValue: request.value,
                    error: reason,
                });
                throw new Error(`Failed to write property with all possible data types: ${reason}`);
            }
            this._debug("writeProperty", "Write request complete", {
                status: "success",
                address: request.address,
                deviceId: request.deviceId,
                requestId: request.id,
                objectId: request.objectId,
                propertyId: GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE,
                acknowledgement: data,
            });
            return data;
        });
    }
    _writePropertyWithType(request, dataType) {
        return __awaiter(this, void 0, void 0, function* () {
            return new Promise((resolve, reject) => __awaiter(this, void 0, void 0, function* () {
                const client = this.getClient();
                const valueConverted = this._convertValueToBoolean(request.value) ? 1 : 0;
                // NULL relâche la priorité : à ne pas convertir en 0, qui commanderait l'arrêt d'un point tout ou rien
                const release = request.release === true || request.value === null;
                const value = release ? null : dataType === GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_ENUMERATED ? valueConverted : request.value;
                const sadr = !request.SADR || (typeof request.SADR === "object" && Object.keys(request.SADR).length === 0) ? null : request.SADR;
                const priority = this._getBacnetPriority(request);
                this._debug("_writePropertyWithType", "Sending writeProperty", {
                    status: "pending",
                    address: request.address,
                    deviceId: request.deviceId,
                    requestId: request.id,
                    objectId: request.objectId,
                    propertyId: GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE,
                    value: this._summarizeBacnetValue({ type: dataType, value }),
                    priority,
                });
                client.writeProperty(request.address, sadr, request.objectId, GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE, [{ type: dataType, value: value }], { priority }, (err, value) => {
                    if (err) {
                        this._debug("_writePropertyWithType", "Write response", {
                            status: "error",
                            address: request.address,
                            requestId: request.id,
                            objectId: request.objectId,
                            propertyId: GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE,
                            typeCode: dataType,
                            typeName: this._getApplicationTagName(dataType),
                            error: err.message || err,
                        });
                        reject(err);
                        return;
                    }
                    this._debug("_writePropertyWithType", "Write response", {
                        status: "success",
                        address: request.address,
                        requestId: request.id,
                        objectId: request.objectId,
                        propertyId: GlobalVariables_1.PropertyIds.PROP_PRESENT_VALUE,
                        typeCode: dataType,
                        typeName: this._getApplicationTagName(dataType),
                        acknowledgement: value,
                    });
                    resolve(value);
                });
            }));
        });
    }
    _convertValueToBoolean(value) {
        if (typeof value === "boolean")
            return value;
        if (typeof value === "number")
            return value !== 0;
        if (typeof value === "string") {
            const val = value.toLowerCase();
            return val === "true" || val === "1";
        }
        return false;
    }
    _releasePriority(request, type) {
        return __awaiter(this, void 0, void 0, function* () {
            const requestCopy = JSON.parse(JSON.stringify(request));
            requestCopy.value = null;
            return this._writePropertyWithType(requestCopy, type);
        });
    }
    //////////////////////////////////////////////////////////////////////
    ////                             OTHER UTILITIES                  ////
    //////////////////////////////////////////////////////////////////////
    _getPropertyValue(address, sadr, objectId, propertyId) {
        return __awaiter(this, void 0, void 0, function* () {
            const data = yield this.readProperty(address, sadr, objectId, propertyId);
            const formated = this._formatProperty(data);
            return formated;
        });
    }
    getDeviceId(address, sadr) {
        return __awaiter(this, void 0, void 0, function* () {
            const objectId = { type: GlobalVariables_1.ObjectTypes.OBJECT_DEVICE, instance: GlobalVariables_1.PropertyIds.MAX_BACNET_PROPERTY_ID };
            const data = yield this.readProperty(address, sadr, objectId, GlobalVariables_1.PropertyIds.PROP_OBJECT_IDENTIFIER);
            return data.values[0].value.instance;
        });
    }
    _formatProperty(propertyValue) {
        if (propertyValue) {
            const { values, property } = propertyValue;
            const obj = {};
            for (const { id, value } of values) {
                const argId = id || (property === null || property === void 0 ? void 0 : property.id);
                const propertyName = this._getPropertyNameByCode(argId);
                if (propertyName) {
                    obj[propertyName] = this._formatCurrentValue(this._getObjValue(value), property === null || property === void 0 ? void 0 : property.type);
                }
            }
            if (typeof obj.units !== "undefined") {
                if (typeof obj.units === "object")
                    obj.units = "";
                else
                    obj.units = this._getUnitsByCode(obj.units);
            }
            return obj;
        }
        return {};
    }
    _getObjValue(value) {
        let temp_value = value;
        if (!(0, functions_1.isValidValue)(value) && !(0, functions_1.isValidValueArray)(value) && typeof value !== "object")
            temp_value = value;
        if ((0, functions_1.isValidValue)(value))
            temp_value = value.value;
        if ((0, functions_1.isValidValueArray)(value))
            temp_value = value.map((v) => v.value);
        if (Array.isArray(temp_value) && temp_value.length === 1)
            return temp_value[0];
        return temp_value;
        // return typeof temp_value === "object" ? "" : temp_value;
    }
    _formatCurrentValue(value, type) {
        // avant le type : une erreur sur un point tout ou rien serait prise pour l'état 1 (alarme active, par exemple)
        if (!Array.isArray(value) && this._isBacnetErrorValue(value))
            return "";
        if ([GlobalVariables_1.ObjectTypes.OBJECT_BINARY_INPUT, GlobalVariables_1.ObjectTypes.OBJECT_BINARY_OUTPUT, GlobalVariables_1.ObjectTypes.OBJECT_BINARY_VALUE, GlobalVariables_1.ObjectTypes.OBJECT_BINARY_LIGHTING_OUTPUT].indexOf(type) !== -1) {
            return value ? true : false;
        }
        return value;
    }
    _getPropertyNameByCode(type) {
        const property = GlobalVariables_1.PropertyNames[type];
        if (property)
            return property.toLocaleLowerCase().replace("prop_", "");
        return;
    }
    _getObjectTypeByCode(typeCode) {
        const property = GlobalVariables_1.ObjectTypesCode[typeCode];
        if (property)
            return property.toLocaleLowerCase().replace("object_", "");
        return;
    }
    _getUnitsByCode(typeCode) {
        const property = GlobalVariables_1.UNITS_TYPES[typeCode];
        if (property)
            return property.toLocaleLowerCase().replace("units_", "").replace("_", " ");
        return;
    }
    _getPossibleDataTypes(type) {
        const analogTypes = new Set([GlobalVariables_1.ObjectTypes.OBJECT_ANALOG_INPUT, GlobalVariables_1.ObjectTypes.OBJECT_ANALOG_OUTPUT, GlobalVariables_1.ObjectTypes.OBJECT_ANALOG_VALUE]);
        const multiStateTypes = new Set([GlobalVariables_1.ObjectTypes.OBJECT_MULTI_STATE_INPUT, GlobalVariables_1.ObjectTypes.OBJECT_MULTI_STATE_OUTPUT, GlobalVariables_1.ObjectTypes.OBJECT_MULTI_STATE_VALUE]);
        const binaryTypes = new Set([GlobalVariables_1.ObjectTypes.OBJECT_BINARY_INPUT, GlobalVariables_1.ObjectTypes.OBJECT_BINARY_OUTPUT, GlobalVariables_1.ObjectTypes.OBJECT_BINARY_VALUE, GlobalVariables_1.ObjectTypes.OBJECT_BINARY_LIGHTING_OUTPUT]);
        // Present_Value d'un objet analogique est un REAL (ASHRAE 135 §12.2-12.4).
        // L'ancien ordre UNSIGNED -> SIGNED -> REAL faisait accepter 21.5 encodé en UNSIGNED = 21
        // par les automates tolérants : la consigne était tronquée sans erreur.
        if (analogTypes.has(type)) {
            return [GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_REAL, GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_DOUBLE, GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_UNSIGNED_INT, GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_SIGNED_INT];
        }
        // Present_Value d'un objet multi-états est un Unsigned
        if (multiStateTypes.has(type)) {
            return [GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_UNSIGNED_INT];
        }
        if (binaryTypes.has(type))
            return [GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_ENUMERATED, GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_BOOLEAN];
        return [GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_OCTET_STRING, GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_CHARACTER_STRING, GlobalVariables_1.APPLICATION_TAGS.BACNET_APPLICATION_TAG_BIT_STRING];
    }
    _getBacnetPriority(req) {
        // if priority is defined in REQ
        if (req.priority && !isNaN(parseInt(req.priority)))
            return parseInt(req.priority);
        // else if priority is defined in .env
        if (process.env.BACNET_PRIORITY && !isNaN(parseInt(process.env.BACNET_PRIORITY)))
            return parseInt(process.env.BACNET_PRIORITY);
        // else use low priority
        return 16;
    }
}
const BacnetUtilities = BacnetUtilitiesClass.getInstance();
exports.BacnetUtilities = BacnetUtilities;
exports.default = BacnetUtilities;
//# sourceMappingURL=BacnetUtilities.js.map