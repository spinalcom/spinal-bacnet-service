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

import * as lodash from "lodash";
import bacnet from "bacstack";
import { ObjectTypes, PropertyIds, PropertyNames, ObjectTypesCode, UNITS_TYPES, APPLICATION_TAGS } from "./GlobalVariables";
import { IDevice, IDiscoverDevicesOptions, IObjectId, IReadPropertyMultiple, IRequestArray, IReadProperty, ICovData, IWriteRequest, IPointStatus } from "../Interfaces";
import { SEGMENTATIONS } from "./GlobalVariables";
import { EventEmitter } from "node:events";
import { CLIENT_RESET_EVENT } from "./constants";
import { isValidValue, isValidValueArray } from "./functions";
import { printDebugLog } from "./debug_logs";
import { performance } from "node:perf_hooks";
import { spawn } from "node:child_process";
import { listBroadcastTargets, usesAllInterfaces } from "./broadcastTargets";
import { currentRequest, reportProgress, throwIfCancelled } from "./requestContext";

type BacnetReadErrorCategory = "bacnetError" | "reject" | "abort" | "timeout" | "localError";

interface BacnetReadTracker {
	requestedKeys: Set<string>;
	firstAttemptSuccessKeys: Set<string>;
	finalSuccessKeys: Set<string>;
	finalErrorByKey: Map<string, BacnetReadErrorCategory>;
	retries: number;
	errorsByCategory: Record<BacnetReadErrorCategory, number>;
	successfulRequestDurationsMs: number[];
}

type DiscoverIpTarget = NonNullable<IDiscoverDevicesOptions["ips"]>[number];
type DiscoverClientOptions = Pick<IDiscoverDevicesOptions, "port" | "interface" | "broadcastAddress" | "apduTimeout">;

interface PingResult {
	reachable: boolean;
	responseTimeMs: number | null;
}

function pingHost(host: string): Promise<PingResult> {
	return new Promise((resolve, reject) => {
		const args = process.platform === "win32" ? ["-n", "1", "-w", "2000", host] : process.platform === "darwin" ? ["-n", "-c", "1", "-W", "2000", host] : ["-n", "-c", "1", "-W", "2", host];
		const child = spawn("ping", args, { stdio: ["ignore", "pipe", "ignore"] });
		let output = "";
		let settled = false;

		const timeout = setTimeout(() => {
			child.kill();
			if (settled) return;
			settled = true;
			resolve({ reachable: false, responseTimeMs: null });
		}, 3000);
		timeout.unref();

		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			output += chunk;
		});
		child.once("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			reject(new Error(`Unable to run ICMP ping: ${error.message}`));
		});
		child.once("close", (code) => {
			if (settled) return;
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
export class DeviceLostError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DeviceLostError";
	}
}

/** erreurs qui arrêtent toute la lecture (annulation, automate perdu), au contraire d'un objet illisible */
function isFatalReadError(error: any): boolean {
	return error?.name === "RequestCancelledError" || error?.name === "DeviceLostError";
}

class BacnetUtilitiesClass extends EventEmitter {
	private static instance: BacnetUtilitiesClass;
	private _client: bacnet = null;
	private readonly _DISCOVERY_WAIT_MS = 15 * 1000;
	private readonly _POINT_READ_CONCURRENCY = 8;
	private readonly _TIMEOUTS_BEFORE_DEVICE_CHECK = 3;
	/** borne de sécurité de la lecture élément par élément (aucun automate réel n'en approche) */
	private readonly _MAX_OBJECT_LIST_ITEMS = Number.parseInt(process.env.BACNET_MAX_OBJECT_LIST_ITEMS || "", 10) || 20000;
	/** au-delà de cette proportion d'éléments illisibles, la liste est considérée comme non fiable */
	private readonly _MAX_FRAGMENT_FAILURE_RATIO = 0.2;
	/**
	 * Automate perdu en cours de lecture : après un paquet ou un objet illisible (chacun coûte déjà plusieurs
	 * délais réseau), ou après quelques éléments d'Object_List illisibles de suite, on revérifie qu'il répond
	 * (une lecture, immédiate s'il est en ligne) ; s'il ne répond plus, la lecture s'arrête au lieu d'enchaîner
	 * les délais réseau jusqu'au plafond de la requête.
	 */
	private readonly _LOST_DEVICE_DETAIL_STEPS = 1;
	/** relecture des noms manquants : abandon après ce nombre de délais dépassés d'affilée */
	private readonly _MAX_NAME_TIMEOUTS = 3;
	private readonly _LOST_DEVICE_LIST_ITEMS = 3;

	private _debug(scope: string, message: string, data?: any): void {
		if (typeof data === "undefined") {
			printDebugLog(`[BacnetUtilities] ==> [${scope}] ${message}`);
			return;
		}

		printDebugLog(`[BacnetUtilities] ==> [${scope}] ${message}`, data);
	}

	private _getApplicationTagName(typeCode: unknown): string | undefined {
		if (typeof typeCode !== "number") return;
		return Object.entries(APPLICATION_TAGS).find(([, code]) => code === typeCode)?.[0];
	}

	private _summarizeBacnetValue(value: any): any {
		if (Array.isArray(value)) {
			const limit = 20;
			const summary = value.slice(0, limit).map((item) => this._summarizeBacnetValue(item));
			if (value.length > limit) summary.push({ truncatedItems: value.length - limit });
			return summary;
		}
		if (!value || typeof value !== "object") return value;

		if (typeof value.type === "number" && "value" in value) {
			return {
				typeCode: value.type,
				typeName: this._getApplicationTagName(value.type),
				value: this._summarizeBacnetValue(value.value),
			};
		}

		return Object.fromEntries(Object.entries(value).map(([key, nestedValue]) => [key, this._summarizeBacnetValue(nestedValue)]));
	}

	private _summarizeReadPropertyResponse(data: any): any[] {
		return (data?.values || []).map((property: any) => ({
			propertyId: property.id ?? data.property?.id,
			arrayIndex: property.index,
			value: this._summarizeBacnetValue(property.value),
		}));
	}

	private _summarizeReadPropertyMultipleResponse(data: any): any[] {
		const objects = data?.values || [];
		const summary = objects.slice(0, 50).map((object: any) => ({
			objectId: object.objectId,
			properties: (object.values || []).slice(0, 50).map((property: any) => ({
				propertyId: property.id,
				arrayIndex: property.index,
				value: this._summarizeBacnetValue(property.value),
			})),
		}));
		if (objects.length > 50) summary.push({ truncatedObjects: objects.length - 50 });
		return summary;
	}

	private _toValidPort(value?: string | number): number | undefined {
		if (!value) return;
		const port = Number.parseInt(String(value), 10);
		if (!Number.isInteger(port) || port < 1 || port > 65535) return;
		return port;
	}

	private _toValidTimeout(value?: string | number): number | undefined {
		if (!value) return;
		const timeout = Number.parseInt(String(value), 10);
		if (!Number.isInteger(timeout) || timeout < 1) return;
		return timeout;
	}

	private _toValidTtl(value?: string | number): number | undefined {
		if (!value) return;
		const ttl = Number.parseInt(String(value), 10);
		if (!Number.isInteger(ttl) || ttl < 1 || ttl > 65535) return;
		return ttl;
	}

	private _toValidDeviceId(value?: string | number): number | undefined {
		if (typeof value === "undefined" || value === null) return;
		const deviceId = Number.parseInt(String(value), 10);
		if (!Number.isInteger(deviceId) || deviceId < 0 || deviceId > 4194303) return;
		return deviceId;
	}

	private _configureForeignDeviceRegistration(client: bacnet): void {
		const bbmdAddress = process.env.BACNET_BBMD_ADDRESS;
		if (!bbmdAddress) return;
		this._debug("_configureForeignDeviceRegistration", "Attempting foreign device registration", { bbmdAddress });

		const bbmdPort = this._toValidPort(process.env.BACNET_BBMD_PORT) || 47808;
		const bbmdTtl = this._toValidTtl(process.env.BACNET_BBMD_TTL) || 60;
		const bacnetClient = client as any;

		if (typeof bacnetClient.registerForeignDevice !== "function") {
			this._debug("_configureForeignDeviceRegistration", "registerForeignDevice is not available on this bacstack version");
			return;
		}

		bacnetClient.registerForeignDevice({ address: bbmdAddress, port: bbmdPort }, bbmdTtl, (err: Error | null) => {
			if (err) {
				this._debug("_configureForeignDeviceRegistration", "Foreign Device Registration failed", err.message || err);
				return;
			}

			this._debug("_configureForeignDeviceRegistration", `Foreign Device Registration active on ${bbmdAddress}:${bbmdPort} (ttl=${bbmdTtl}s)`);
		});
	}

	private _resolveDiscoverClientOptions(options?: DiscoverClientOptions) {
		const apduTimeout = this._toValidTimeout(options?.apduTimeout) || this._toValidTimeout(process.env.BACNET_APDU_TIMEOUT) || 6000;
		const port = this._toValidPort(options?.port) || this._toValidPort(process.env.BACNET_PORT);
		const iface = options?.interface || process.env.BACNET_INTERFACE;
		const broadcastAddress = options?.broadcastAddress || process.env.BACNET_BROADCAST_ADDRESS;

		const clientOptions: any = { apduTimeout };
		if (port) clientOptions.port = port;
		if (iface) clientOptions.interface = iface;
		if (broadcastAddress) clientOptions.broadcastAddress = broadcastAddress;

		return clientOptions;
	}

	public async pingDevice(host: string): Promise<PingResult> {
		const normalizedHost = host?.trim();
		if (!normalizedHost) throw new Error("A device host is required to run an ICMP ping");

		this._debug("pingDevice", `Pinging device at ${normalizedHost}`);
		return pingHost(normalizedHost).then((result) => {
			const { reachable, responseTimeMs } = result;

			const message = reachable ? `Device at ${normalizedHost} is reachable (response time: ${responseTimeMs}ms)` : `Device at ${normalizedHost} is not reachable`;
			this._debug("pingDevice", message);

			return result;
		});
	}

	private _toDiscoveryMapKey(address: string | undefined, deviceId: string | number | undefined, sadr: any): string {
		return `${address || ""}_${deviceId || ""}_${JSON.stringify(sadr || "")}`;
	}

	private _mapIAmDevice(device: any): IDevice {
		return {
			address: device.address,
			deviceId: device.deviceId,
			maxApdu: device.maxApdu,
			segmentation: device.segmentation,
			vendorId: device.vendorId,
			SADR: device.SADR,
		};
	}

	private _getDiscoverTargets(options?: IDiscoverDevicesOptions): DiscoverIpTarget[] {
		return Array.isArray(options?.ips) ? options.ips : [];
	}

	private _getUnicastTargets(targets: DiscoverIpTarget[]): Array<{ address: string; deviceId?: string | number }> {
		return targets.filter((target) => (!target.process || target.process === "unicast") && target.address?.trim()).map((target) => ({ address: target.address, deviceId: target.deviceId }));
	}

	private _runTargetedDiscovery(client: bacnet, targets: DiscoverIpTarget[], fail: (err: Error) => void): void {
		this._debug("discoverDevices", "Launching targeted discovery", {
			targets: targets.length,
			unicastTargets: targets.filter((target) => (!target.process || target.process === "unicast") && target.address?.trim()).length,
			bbmdTargets: targets.filter((target) => target.process === "bbmd" && target.address?.trim()).length,
		});

		for (const target of targets) {
			if (!target.address?.trim()) {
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
				this._registerForeignForDiscovery(client, target.address, (err?: Error) => {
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
	private _sendBroadcastWhoIs(client: bacnet, clientOptions: DiscoverClientOptions): void {
		client.whoIs();
		if (!usesAllInterfaces(clientOptions)) {
			this._debug("discoverDevices", "Sending broadcast whoIs", { interface: clientOptions.interface, broadcastAddress: clientOptions.broadcastAddress });
			return;
		}

		const targets = listBroadcastTargets();
		this._debug("discoverDevices", "Sending broadcast whoIs on every interface", targets);
		for (const target of targets) (client as any).whoIs({ address: target.broadcast, broadcast: true });
	}

	private _registerForeignForDiscovery(client: bacnet, bbmdAddress: string, next: (err?: Error) => void): void {
		const bbmdPort = this._toValidPort(process.env.BACNET_BBMD_PORT) || 47808;
		const bbmdTtl = this._toValidTtl(process.env.BACNET_BBMD_TTL) || 60;
		const currentClient = client as any;
		this._debug("_registerForeignForDiscovery", "Registering foreign device for discovery", { bbmdAddress, bbmdPort, bbmdTtl });

		if (!bbmdAddress) {
			next(new Error("discoverDevicesDynamic: bbmdAddress is required in bbmd mode"));
			return;
		}

		if (typeof currentClient.registerForeignDevice !== "function") {
			next(new Error("discoverDevicesDynamic: registerForeignDevice is not available on this bacstack version"));
			return;
		}

		currentClient.registerForeignDevice({ address: bbmdAddress, port: bbmdPort }, bbmdTtl, (err: Error | null) => {
			if (err) return next(err);
			this._debug("_registerForeignForDiscovery", "Foreign registration successful");
			next();
		});
	}

	private _readPropertyWithClient(client: bacnet, address: string, objectId: IObjectId, propertyId: number | string, options: any = {}): Promise<any> {
		this._debug("_readPropertyWithClient", "Request start", { status: "pending", address, objectId, propertyId, options });
		return new Promise((resolve, reject) => {
			client.readProperty(address, null, objectId, propertyId, options, (err: Error, data: any) => {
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

	private _extractFirstReadPropertyValue(data: any): any {
		return this._getObjValue(data?.values?.[0]?.value);
	}

	private _isValidDeviceName(name: unknown): name is string {
		return typeof name === "string" && name.trim().length > 0;
	}

	private async _ensureDiscoveredDeviceName(client: bacnet, device: IDevice): Promise<string | undefined> {
		if (!device.address) return;
		if (this._isValidDeviceName(device.name)) return device.name;

		const resolvedDeviceId = this._toValidDeviceId(device.deviceId);
		if (typeof resolvedDeviceId === "undefined") return;

		try {
			const data = await this._readPropertyWithClient(client, device.address, { type: ObjectTypes.OBJECT_DEVICE, instance: resolvedDeviceId }, PropertyIds.PROP_OBJECT_NAME);
			const name = this._extractFirstReadPropertyValue(data);
			if (!this._isValidDeviceName(name)) return;
			return name;
		} catch (error) {
			this._debug("_ensureDiscoveredDeviceName", "Failed to read PROP_OBJECT_NAME", { address: device.address, deviceId: device.deviceId, error });
			return;
		}
	}

	private async _filterUnresponsiveDiscoveredDevices(client: bacnet, devicesMap: Map<string, IDevice>): Promise<void> {
		await this._runWithConcurrency(Array.from(devicesMap.entries()), this._DISCOVERY_PROBE_CONCURRENCY, async ([key, device]) => {
			throwIfCancelled();
			const name = await this._ensureDiscoveredDeviceName(client, device);
			if (!this._isValidDeviceName(name)) {
				this._debug("_filterUnresponsiveDiscoveredDevices", "Dropping device with empty name", { address: device.address, deviceId: device.deviceId });
				devicesMap.delete(key);
				return;
			}

			device.name = name;
			devicesMap.set(key, device);
		});
	}

	private async _discoverDeviceByReadProperty(client: bacnet, target: { address: string; deviceId?: string | number }): Promise<IDevice | undefined> {
		this._debug("_discoverDeviceByReadProperty", "Start fallback discovery", target);
		let resolvedDeviceId = this._toValidDeviceId(target.deviceId);
		if (typeof resolvedDeviceId === "undefined") {
			// deviceId inconnu : l'instance joker 4194303 est acceptée par tout équipement BACnet
			// et renvoie son vrai Object_Identifier
			try {
				const data = await this._readPropertyWithClient(client, target.address, { type: ObjectTypes.OBJECT_DEVICE, instance: 4194303 }, PropertyIds.PROP_OBJECT_IDENTIFIER);
				resolvedDeviceId = this._toValidDeviceId(data?.values?.[0]?.value?.instance);
			} catch (error) {
				this._debug("_discoverDeviceByReadProperty", "Wildcard device read failed", { address: target.address, error });
			}
			if (typeof resolvedDeviceId === "undefined") return;
		}
		const deviceObjectId = { type: ObjectTypes.OBJECT_DEVICE, instance: resolvedDeviceId };

		const readOptionalValue = async (propertyId: number): Promise<any> => {
			try {
				const data = await this._readPropertyWithClient(client, target.address, deviceObjectId, propertyId);
				return this._extractFirstReadPropertyValue(data);
			} catch (error) {
				return undefined;
			}
		};

		const [name, description, segmentation, vendorId, maxApdu, objectType] = await Promise.all([readOptionalValue(PropertyIds.PROP_OBJECT_NAME), readOptionalValue(PropertyIds.PROP_DESCRIPTION), readOptionalValue(PropertyIds.PROP_SEGMENTATION_SUPPORTED), readOptionalValue(PropertyIds.PROP_VENDOR_IDENTIFIER), readOptionalValue(PropertyIds.PROP_MAX_APDU_LENGTH_ACCEPTED), readOptionalValue(PropertyIds.PROP_OBJECT_TYPE)]);

		if (!this._isValidDeviceName(name)) {
			this._debug("_discoverDeviceByReadProperty", "Empty device name, considered unresponsive", { address: target.address, deviceId: resolvedDeviceId });
			return;
		}

		const typeId = typeof objectType === "number" ? objectType : ObjectTypes.OBJECT_DEVICE;

		const device: IDevice = {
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
	}

	/** nombre de cibles sondées en parallèle à la fin d'une découverte unicast */
	private readonly _DISCOVERY_PROBE_CONCURRENCY = Number.parseInt(process.env.BACNET_DISCOVERY_PROBE_CONCURRENCY || "", 10) || 8;

	/**
	 * Sonde ReadProperty des cibles unicast qui n'ont pas répondu au Who-Is.
	 * Auparavant séquentielle : ~6 s par adresse muette, soit plus de 7 min pour 70 adresses.
	 * Maintenant par lots de _DISCOVERY_PROBE_CONCURRENCY, avec progression et arrêt sur annulation.
	 */
	private async _fallbackUnicastDiscoveryWithReadProperty(client: bacnet, targets: Array<{ address: string; deviceId?: string | number }>, devicesMap: Map<string, IDevice>): Promise<void> {
		const answered = new Set(Array.from(devicesMap.values()).map((device) => device.address));
		const pending = targets.filter((target) => target.address && !answered.has(target.address));
		this._debug("_fallbackUnicastDiscoveryWithReadProperty", "Starting unicast fallback for targets", pending.length);

		let done = 0;
		reportProgress({ stage: "discoveryProbe", done, total: pending.length });

		await this._runWithConcurrency(pending, this._DISCOVERY_PROBE_CONCURRENCY, async (target) => {
			throwIfCancelled();
			try {
				const discovered = await this._discoverDeviceByReadProperty(client, target);
				if (discovered) {
					const key = `${discovered.address || ""}_${discovered.deviceId || ""}_`;
					devicesMap.set(key, discovered);
					this._debug("_fallbackUnicastDiscoveryWithReadProperty", "Discovered by readProperty", { target: target.address, deviceId: discovered.deviceId });
				}
			} catch (error) {
				this._debug("_fallbackUnicastDiscoveryWithReadProperty", `Fallback failed for ${target.address}`, error);
			}
			reportProgress({ stage: "discoveryProbe", done: ++done, total: pending.length });
		});
	}

	/** Exécute worker sur chaque élément, au plus `concurrency` à la fois ; la première erreur interrompt les suivants. */
	private async _runWithConcurrency<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
		let next = 0;
		const run = async () => {
			while (next < items.length) {
				const item = items[next++];
				await worker(item);
			}
		};
		await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, run));
	}

	private _getRequiredDeviceAddress(device: IDevice): string {
		const deviceAddress = device.address;
		if (!deviceAddress) throw new Error("Device address is required");
		return deviceAddress;
	}

	private _buildObjectDetailBaseInfo(device: IDevice, objectId: IObjectId): any {
		return {
			objectId,
			id: objectId.instance,
			typeId: objectId.type,
			type: this._getObjectTypeByCode(objectId.type),
			instance: objectId.instance,
			deviceId: device.deviceId,
		};
	}

	private async _readDeviceObjectList(device: IDevice, objectId: IObjectId, deviceAddress: string, deviceAcceptSegmentation: boolean): Promise<any> {
		if (deviceAcceptSegmentation) {
			const params = [{ objectId, properties: [{ id: PropertyIds.PROP_OBJECT_LIST }] }];
			const data = await this.readPropertyMultiple(deviceAddress, device.SADR, params);
			const dataFormatted = data.values.map((el) => el.values.map((el2) => this._formatCurrentValue(el2.value, el.objectId.type)));
			return lodash.flattenDeep(dataFormatted);
		}

		const data = await this.readProperty(deviceAddress, device.SADR, objectId, PropertyIds.PROP_OBJECT_LIST);
		return data.values;
	}

	private async _recoverDeviceObjectListFromError(error: any, device: IDevice, objectId: IObjectId, deviceAddress: string, deviceAcceptSegmentation: boolean): Promise<any> {
		// Abort 4 : segmentation non supportée ; Abort 1 : réponse trop longue pour l'automate
		if (error?.message?.match(/reason:[14]\b/i) || error?.message?.match(/err_timeout/i)) {
			return this.getItemListByFragment(device, objectId);
		}

		if (deviceAcceptSegmentation) {
			const data = await this.readProperty(deviceAddress, device.SADR, objectId, PropertyIds.PROP_OBJECT_LIST);
			return data.values;
		}

		throw error;
	}

	private async _readObjectPropertiesSequentially(deviceAddress: string, sadr: any, objectId: IObjectId, properties: number[], itemInfo: any): Promise<number> {
		let failedCount = 0;

		while (properties.length > 0) {
			try {
				const property = properties.shift();
				if (typeof property === "undefined") continue;

				const formated = await this._getPropertyValue(deviceAddress, sadr, objectId, property);
				for (const key in formated) {
					itemInfo[key] = formated[key];
				}
			} catch (error) {
				failedCount++;
			}
		}

		return failedCount;
	}

	private constructor() {
		super();
	}

	public static getInstance(): BacnetUtilitiesClass {
		if (!this.instance) this.instance = new BacnetUtilitiesClass();
		return this.instance;
	}

	public createNewBacnetClient(timeout: number = 3000): bacnet {
		const apduTimeout = this._toValidTimeout(process.env.BACNET_APDU_TIMEOUT) || timeout;
		const port = this._toValidPort(process.env.BACNET_PORT);
		const interfaceAddress = process.env.BACNET_INTERFACE;
		const broadcastAddress = process.env.BACNET_BROADCAST_ADDRESS;

		const options: any = { apduTimeout };

		if (port) options.port = port;
		if (interfaceAddress) options.interface = interfaceAddress;
		if (broadcastAddress) options.broadcastAddress = broadcastAddress;
		this._debug("createNewBacnetClient", "Creating BACnet client", options);

		const client = new bacnet(options);
		this._listenClientErrorEvent(client);
		this._configureForeignDeviceRegistration(client);
		this._debug("createNewBacnetClient", "BACnet client created");
		return client;
	}

	public getClient(): bacnet {
		if (!this._client) {
			this._debug("getClient", "No shared client found, creating one");
			this._client = this.createNewBacnetClient();
		}

		return this._client;
	}

	public discoverDevices(options?: IDiscoverDevicesOptions): Promise<IDevice[]> {
		const waitMs = this._DISCOVERY_WAIT_MS;
		this._debug("discoverDevices", "Discovery requested", {
			mode: options?.mode || "broadcast",
			clientOptions: this._resolveDiscoverClientOptions(options),
			targets: options?.ips || [],
		});
		return new Promise((resolve, reject) => {
			const mode = options?.mode || "broadcast";
			const targets = this._getDiscoverTargets(options);
			const unicastTargets = this._getUnicastTargets(targets);
			const clientOptions = this._resolveDiscoverClientOptions(options);
			const sharedClientOptions = this._resolveDiscoverClientOptions();
			const useSharedClient = clientOptions.port === sharedClientOptions.port && clientOptions.interface === sharedClientOptions.interface && clientOptions.broadcastAddress === sharedClientOptions.broadcastAddress;

			const discoveryClient = useSharedClient ? this.getClient() : new bacnet(clientOptions);
			const devicesMap = new Map<string, IDevice>();
			let settled = false;
			let lastIAmAt = Date.now();
			const onIAm = (device: any) => {
				lastIAmAt = Date.now();
				const key = this._toDiscoveryMapKey(device.address, device.deviceId, device.SADR);
				this._debug("discoverDevices", "Received iAm", { address: device.address, deviceId: device.deviceId });
				devicesMap.set(key, this._mapIAmDevice(device));
			};
			const onError = (err: Error) => {
				this._debug("discoverDevices", "Discovery client error", err?.message || err);
			};

			// Cleanup and finalize functions for the discovery process
			const cleanup = () => {
				this._debug("discoverDevices", "Cleanup discovery listeners and socket", { sharedClient: useSharedClient });
				discoveryClient.removeListener("iAm", onIAm);
				discoveryClient.removeListener("error", onError);
				if (!useSharedClient) {
					try {
						discoveryClient.close();
					} catch (error) {
						this._debug("discoverDevices", "Close error", error);
					}
				}
			};

			// Finalize the discovery process by cleaning up and resolving the promise with discovered devices
			const finalize = async () => {
				if (settled) return;
				settled = true;
				this._debug("discoverDevices", "Finalize discovery", { devicesFound: devicesMap.size });

				try {
					// sonde ReadProperty pour CHAQUE cible unicast qui n'a pas répondu au Who-Is
					// (auparavant uniquement quand aucun automate n'avait répondu)
					if (unicastTargets.length > 0) {
						await this._fallbackUnicastDiscoveryWithReadProperty(discoveryClient, unicastTargets, devicesMap);
					}

					if (devicesMap.size > 0) {
						await this._filterUnresponsiveDiscoveredDevices(discoveryClient, devicesMap);
					}
				} catch (error: any) {
					// annulation / échéance : auparavant une erreur ici laissait la promesse sans réponse
					cleanup();
					reject(error);
					return;
				}

				cleanup();
				this._debug("discoverDevices", "Discovery finished", { devicesFound: devicesMap.size });
				resolve(Array.from(devicesMap.values()));
			};

			// Handle discovery failure by cleaning up and rejecting the promise
			const fail = (err: Error) => {
				if (settled) return;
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
			const quietMs = Number(process.env.BACNET_DISCOVERY_QUIET_MS ?? 2000);
			const minWaitMs = Number(process.env.BACNET_DISCOVERY_MIN_WAIT_MS ?? 2000);
			const watcher = setInterval(() => {
				if (currentRequest()?.cancelled) {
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
			} catch (error: any) {
				fail(error);
			}
		});
	}

	private _listenClientErrorEvent(client: bacnet): void {
		client.on("close", () => {
			// printDebugLog("client closed");
			// this._client = null;
		});

		client.on("timeout", (payload?: any) => {
			printDebugLog("client timeout", payload || "");
		});

		client.on("error", (err: Error) => {
			printDebugLog("error client", err.message);
		});
	}

	public [CLIENT_RESET_EVENT]() {
		this._debug("CLIENT_RESET_EVENT", "Resetting shared BACnet client");
		if (this._client) {
			try {
				this._client.close();
			} catch (error) {
				this._debug("CLIENT_RESET_EVENT", "Error while closing BACnet client", error);
			}
		}

		this._client = null;
		this._client = this.createNewBacnetClient();
		this.emit(CLIENT_RESET_EVENT, this._client);
		this._debug("CLIENT_RESET_EVENT", "Shared BACnet client reset complete");

		return this._client;
	}

	////////////////////////////////////////////////////////////////
	////                  READ BACNET DATA                        //
	////////////////////////////////////////////////////////////////

	/**
	 * Taille maximale de paquet demandée aux automates dont les grandes réponses se perdent (clé : adresse + SADR).
	 * `maxApdu` absent : la réduction a été essayée sans succès, inutile de la retenter à chaque lecture.
	 */
	private _packetLimits = new Map<string, { maxApdu?: number; until: number }>();
	private readonly _PACKET_LIMIT_TTL_MS = 24 * 60 * 60 * 1000;
	private readonly _PACKET_RETRY_PAUSE_MS = 5 * 60 * 1000;
	private readonly _REDUCED_MAX_APDU = bacnet.enum.MaxApduLengthAccepted.OCTETS_1024;

	/** automates lus en paquets réduits (santé du service) : le réseau perd leurs grandes réponses */
	public reducedPacketDevices(): { address: string; maxBytes: number }[] {
		const now = Date.now();
		return Array.from(this._packetLimits.entries())
			.filter(([, limit]) => limit.maxApdu !== undefined && limit.until > now)
			.map(([key]) => ({ address: key.split("|")[0], maxBytes: 1024 }));
	}

	/** La réponse peut-elle dépasser 1024 octets ? Estimation : une propriété texte ~64 octets, les autres ~16. */
	private _mayExceedReducedPacket(requests: IRequestArray[]): boolean {
		const lists: number[] = [PropertyIds.PROP_OBJECT_LIST, PropertyIds.PROP_STATE_TEXT];
		const texts: number[] = [PropertyIds.PROP_OBJECT_NAME, PropertyIds.PROP_DESCRIPTION];
		let size = 0;
		for (const { properties } of requests) {
			for (const property of properties) {
				const id = Number(property.id);
				if (lists.includes(id) && property.index === undefined) return true; // un seul élément demandé : petite réponse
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
	private async _readWithPacketLimit<T>(address: string, sadr: any, mayBeLarge: boolean, send: (maxApdu?: number) => Promise<T>): Promise<T> {
		const key = `${address}|${sadr && typeof sadr === "object" && Object.keys(sadr).length > 0 ? JSON.stringify(sadr) : ""}`;
		const activeLimit = () => {
			const entry = this._packetLimits.get(key);
			return entry && entry.until > Date.now() ? entry : undefined;
		};

		const known = activeLimit();
		if (known?.maxApdu !== undefined) return send(known.maxApdu);

		try {
			return await send();
		} catch (error: any) {
			if (!mayBeLarge || !/ERR_TIMEOUT/i.test(String(error?.message || error))) throw error;

			// une lecture parallèle a pu trancher pendant l'attente
			const current = activeLimit();
			if (current && current.maxApdu === undefined) throw error;
			throwIfCancelled();

			let data: T;
			try {
				data = await send(this._REDUCED_MAX_APDU);
			} catch (retryError: any) {
				if (!/ERR_TIMEOUT/i.test(String(retryError?.message || retryError))) throw retryError;
				if (activeLimit()?.maxApdu === undefined) this._packetLimits.set(key, { until: Date.now() + this._PACKET_RETRY_PAUSE_MS });
				throw error;
			}

			if (activeLimit()?.maxApdu === undefined) {
				console.warn(`[BACnet] ${address} : les grandes réponses se perdent sur le réseau (VPN ou tunnel ?), paquets limités à 1024 octets pour cet automate.`);
			}
			this._packetLimits.set(key, { maxApdu: this._REDUCED_MAX_APDU, until: Date.now() + this._PACKET_LIMIT_TTL_MS });
			return data;
		}
	}

	public readPropertyMultiple(address: string, sadr: any, requestArray: IRequestArray | IRequestArray[]): Promise<IReadPropertyMultiple> {
		const requests = Array.isArray(requestArray) ? requestArray : [requestArray];
		return this._readWithPacketLimit(address, sadr, this._mayExceedReducedPacket(requests), (maxApdu) => this._sendReadPropertyMultiple(address, sadr, requests, maxApdu));
	}

	private _sendReadPropertyMultiple(address: string, sadr: any, requests: IRequestArray[], maxApdu?: number): Promise<IReadPropertyMultiple> {
		this._debug("readPropertyMultiple", "Request start", {
			status: "pending",
			address,
			SADR: sadr,
			requestCount: requests.length,
			requests: requests.map(({ objectId, properties }) => ({ objectId, propertyIds: properties.map(({ id }) => id) })),
		});
		return new Promise(async (resolve, reject) => {
			try {
				const client = this.getClient();
				if (sadr && typeof sadr == "object") sadr = Object.keys(sadr).length === 0 ? null : sadr;

				const onResponse = (err: Error, data: any) => {
					if (err) {
						this._debug("readPropertyMultiple", "Request complete", { status: "error", address, error: err.message || err });
						reject(err);
						return;
					}

					this._debug("readPropertyMultiple", "Request complete", {
						status: "success",
						address,
						objectsRetrieved: data?.values?.length || 0,
						values: this._summarizeReadPropertyMultipleResponse(data),
					});
					resolve(data);
				};

				if (maxApdu === undefined) client.readPropertyMultiple(address, sadr, requests, onResponse);
				else client.readPropertyMultiple(address, sadr, requests, { maxApdu }, onResponse);
			} catch (error) {
				this._debug("readPropertyMultiple", "Request complete", { status: "error", address, error });
				reject(error);
			}
		});
	}

	public async readProperty(address: string, sadr: any, objectId: IObjectId, propertyId: number | string, clientOptions?: any): Promise<IReadProperty> {
		// taille imposée par l'appelant : respectée telle quelle
		if (clientOptions?.maxApdu !== undefined) return this._sendReadProperty(address, sadr, objectId, propertyId, clientOptions);
		const mayBeLarge = clientOptions?.arrayIndex === undefined && this._mayExceedReducedPacket([{ objectId, properties: [{ id: propertyId }] } as IRequestArray]);
		return this._readWithPacketLimit(address, sadr, mayBeLarge, (maxApdu) => this._sendReadProperty(address, sadr, objectId, propertyId, maxApdu === undefined ? clientOptions : { ...clientOptions, maxApdu }));
	}

	private async _sendReadProperty(address: string, sadr: any, objectId: IObjectId, propertyId: number | string, clientOptions?: any): Promise<IReadProperty> {
		this._debug("readProperty", "Request start", { status: "pending", address, SADR: sadr, objectId, propertyId, options: clientOptions });
		const client = this.getClient();
		const options = clientOptions || {};
		if (sadr && typeof sadr == "object") sadr = Object.keys(sadr).length === 0 ? null : sadr;

		return new Promise((resolve, reject) => {
			client.readProperty(address, sadr, objectId, propertyId, options, (err: Error, data: any) => {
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
	}

	public async deviceIsAvailable(device: IDevice): Promise<boolean> {
		try {
			await this.readProperty(device.address!, device.SADR, { instance: device.deviceId, type: 8 }, PropertyIds.PROP_OBJECT_NAME);
			this._debug("deviceIsAvailable", "Device is available", { address: device.address, deviceId: device.deviceId });
			return true;
		} catch (error) {
			this._debug("deviceIsAvailable", "Device is unavailable", { address: device.address, deviceId: device.deviceId, error });
			return false;
		}
	}

	////////////////////////////////////////////////////////////////
	////                  GET ALL BACNET OBJECT LIST              //
	////////////////////////////////////////////////////////////////

	public async _getDeviceObjectList(device: IDevice, SENSOR_TYPES: Array<number>, getListUsingFragment: boolean = false): Promise<IObjectId[]> {
		reportProgress({ stage: "objectList" });
		const deviceIsAvailable = await this.deviceIsAvailable(device);
		if (!deviceIsAvailable) throw new Error("Device is not available");

		const objectId = { type: ObjectTypes.OBJECT_DEVICE, instance: device.deviceId };
		let values;
		const deviceAddress = this._getRequiredDeviceAddress(device);

		const deviceAcceptSegmentation = await this.deviceAcceptSegmentation(device);

		try {
			throwIfCancelled();
			if (getListUsingFragment) throw new Error("reason:4"); // Force to use fragment method;
			values = await this._readDeviceObjectList(device, objectId, deviceAddress, deviceAcceptSegmentation);
		} catch (error: any) {
			if (error?.name === "RequestCancelledError") throw error;
			values = await this._recoverDeviceObjectListFromError(error, device, objectId, deviceAddress, deviceAcceptSegmentation);
		}

		// If values is still undefined or empty after trying both methods, throw an error
		if (typeof values === "undefined" || !values?.length) throw new Error("No values found");

		const types = (SENSOR_TYPES || []).map(Number);
		return values.filter((item: any) => item?.value && typeof item.value === "object" && types.indexOf(Number(item.value.type)) !== -1);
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
	public async getItemListByFragment(device: IDevice, objectId: IObjectId): Promise<IObjectId[]> {
		const deviceAddress = this._getRequiredDeviceAddress(device);
		const length = await this._readObjectListLength(device, deviceAddress, objectId);

		if (length !== undefined) return this._readObjectListByIndex(device, deviceAddress, objectId, length);
		return this._readObjectListUntilEnd(device, deviceAddress, objectId);
	}

	private async _readObjectListLength(device: IDevice, deviceAddress: string, objectId: IObjectId): Promise<number | undefined> {
		try {
			throwIfCancelled();
			const data = await this.readProperty(deviceAddress, device.SADR, objectId, PropertyIds.PROP_OBJECT_LIST, { arrayIndex: 0 });
			const raw = data?.values?.[0]?.value;
			const length = typeof raw === "object" && raw !== null ? Number(raw.value) : Number(raw);
			if (Number.isInteger(length) && length >= 0 && length <= this._MAX_OBJECT_LIST_ITEMS) return length;
			this._debug("getItemListByFragment", "Unexpected Object_List length, falling back to bounded iteration", { address: deviceAddress, raw });
		} catch (error: any) {
			if (error?.name === "RequestCancelledError") throw error;
			this._debug("getItemListByFragment", "Object_List length unreadable, falling back to bounded iteration", { address: deviceAddress, error: error?.message });
		}
		return undefined;
	}

	private async _readObjectListItem(device: IDevice, deviceAddress: string, objectId: IObjectId, index: number): Promise<any[]> {
		const data = await this.readProperty(deviceAddress, device.SADR, objectId, PropertyIds.PROP_OBJECT_LIST, { arrayIndex: index });
		return Array.isArray(data?.values) ? data.values : [];
	}

	/** éléments d'Object_List demandés par requête : réduit si l'automate refuse, 1 = élément par élément */
	private readonly _OBJECT_LIST_BATCHES = [25, 8, 1];

	/**
	 * Lit plusieurs éléments d'Object_List en une requête (ReadPropertyMultiple avec index). Rend les éléments par
	 * index ; ceux que l'automate n'a pas donnés sont absents. Rejette si la réponse n'est pas celle demandée.
	 */
	private async _readObjectListBatch(device: IDevice, deviceAddress: string, objectId: IObjectId, from: number, to: number): Promise<Map<number, any>> {
		const properties = Array.from({ length: to - from + 1 }, (_, i) => ({ id: PropertyIds.PROP_OBJECT_LIST, index: from + i }));
		const data: any = await this.readPropertyMultiple(deviceAddress, device.SADR, [{ objectId, properties }]);
		const items = new Map<number, any>();
		for (const property of data?.values?.[0]?.values || []) {
			const [item, ...others] = property.value || [];
			// un index ignoré par l'automate (liste entière, autre élément) fausserait la liste
			if (others.length || !(property.index >= from && property.index <= to)) throw new Error("Object_List: unexpected answer to an indexed ReadPropertyMultiple");
			if (item?.value && typeof item.value === "object" && item.value.instance !== undefined) items.set(property.index, item);
		}
		if (!items.size) throw new Error("Object_List: no item in the indexed ReadPropertyMultiple answer");
		return items;
	}

	private async _readObjectListByIndex(device: IDevice, deviceAddress: string, objectId: IObjectId, length: number): Promise<IObjectId[]> {
		const items: any[] = [];
		let failed = 0;
		let consecutiveFailures = 0;
		const batches = (await this.deviceSupportsRpm(device)) ? [...this._OBJECT_LIST_BATCHES] : [1];

		for (let from = 1; from <= length; ) {
			throwIfCancelled();
			const to = Math.min(length, from + batches[0] - 1);
			let batch = new Map<number, any>();
			if (batches[0] > 1) {
				try {
					batch = await this._readObjectListBatch(device, deviceAddress, objectId, from, to);
				} catch (error: any) {
					if (isFatalReadError(error)) throw error;
					this._debug("getItemListByFragment", "Object_List batch refused, asking for fewer items", { address: deviceAddress, size: batches[0], error: error?.message });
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
				throwIfCancelled();
				let values: any[] | undefined;
				for (let attempt = 0; attempt < 2 && values === undefined; attempt++) {
					try {
						values = await this._readObjectListItem(device, deviceAddress, objectId, index);
					} catch (error: any) {
						if (error?.name === "RequestCancelledError") throw error;
						if (attempt === 1) failed++;
					}
				}
				if (values) {
					items.push(...values);
					consecutiveFailures = 0;
				} else consecutiveFailures = await this._checkDeviceAfterFailures(device, ++consecutiveFailures, this._LOST_DEVICE_LIST_ITEMS, "Object_List");
				reportProgress({ stage: "objectList", done: index, total: length, failed: values === undefined });
			}
			if (batch.has(to)) reportProgress({ stage: "objectList", done: to, total: length });
			from = to + 1;
		}

		if (length > 0 && failed / length > this._MAX_FRAGMENT_FAILURE_RATIO) {
			throw new Error(`Object_List: ${failed}/${length} items unreadable`);
		}
		if (failed) this._debug("getItemListByFragment", "Some Object_List items were unreadable", { address: deviceAddress, failed, length });
		return this._dedupeObjectList(items);
	}

	private async _readObjectListUntilEnd(device: IDevice, deviceAddress: string, objectId: IObjectId): Promise<IObjectId[]> {
		const items: any[] = [];
		let previousKey = "";

		for (let index = 1; index <= this._MAX_OBJECT_LIST_ITEMS; index++) {
			throwIfCancelled();
			let values: any[];
			try {
				values = await this._readObjectListItem(device, deviceAddress, objectId, index);
			} catch (error: any) {
				if (error?.name === "RequestCancelledError") throw error;
				if (items.length === 0) throw error;
				break; // la plupart des automates répondent par une erreur après le dernier élément
			}

			if (values.length === 0) break; // réponse vide : fin de liste
			const key = JSON.stringify(values.map((v: any) => v?.value));
			if (key === previousKey) break; // automate qui répète le dernier élément
			previousKey = key;

			items.push(...values);
			reportProgress({ stage: "objectList", done: index });
		}

		return this._dedupeObjectList(items);
	}

	private _dedupeObjectList(items: any[]): any[] {
		const seen = new Set<string>();
		return items.filter((item) => {
			const value = item?.value;
			if (!value || typeof value !== "object") return false;
			const key = `${value.type}:${value.instance}`;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}

	////////////////////////////////////////////////////////////////
	////                  GET OBJECT DETAIL                       //
	////////////////////////////////////////////////////////////////

	public async _getObjectDetail(device: IDevice, objects: IObjectId[]): Promise<{ [key: string]: string | boolean | number }[]> {
		const deviceIsAvailable = await this.deviceIsAvailable(device);
		if (!deviceIsAvailable) throw new Error("Device is not available");

		let objectLists: (IObjectId | IObjectId[])[] = [...objects];

		let objectListDetails: { [key: string]: string | boolean | number }[] = [];
		const useRpm = await this.deviceSupportsRpm(device);

		if (useRpm) {
			objectLists = lodash.chunk(objects, 10) as IObjectId[][];
		}

		const total = objects.length;
		let done = 0;
		reportProgress({ stage: "objectDetail", done, total });

		// échecs de suite : un paquet (ou un objet) illisible est sauté, mais un automate perdu arrête la lecture
		let consecutiveFailures = 0;
		const threshold = this._LOST_DEVICE_DETAIL_STEPS;

		while (objectLists.length > 0) {
			throwIfCancelled();
			const object: any = objectLists.shift();
			done += Array.isArray(object) ? object.length : 1;
			let ok = false;
			if (object) {
				try {
					// disponibilité déjà vérifiée ci-dessus : on n'ajoute plus un ReadProperty par paquet / par objet
					const res = useRpm ? await this._getObjectDetailWithReadPropertyMultiple(device, object, true) : await this._getObjectDetailWithReadProperty(device, object, true);
					objectListDetails.push(res);
					ok = true;
				} catch (err: any) {
					if (isFatalReadError(err)) throw err;
					if (useRpm) {
						try {
							// avant : un paquet entièrement illisible faisait échouer toute la lecture
							const itemsFound = await this._retryGetObjectDetailWithReadProperty(object, device);
							if (itemsFound.length > 0) objectListDetails.push(itemsFound);
							ok = true;
						} catch (retryError: any) {
							if (isFatalReadError(retryError)) throw retryError;
						}
					}
				}
			}
			if (ok) consecutiveFailures = 0;
			else consecutiveFailures = await this._checkDeviceAfterFailures(device, ++consecutiveFailures, threshold, "object detail");
			// un pas en échec signale la progression sans repousser l'échéance de la requête
			reportProgress({ stage: "objectDetail", done, total, failed: !ok });
		}

		if (useRpm) objectListDetails = lodash.flattenDeep(objectListDetails as any[]);

		return this._completeMissingNames(device, objects, objectListDetails);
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
	public async getPointStatus(device: IDevice, objects: IObjectId[], options: { texts?: boolean; values?: boolean } = {}): Promise<IPointStatus[]> {
		const address = this._getRequiredDeviceAddress(device);
		const useRpm = await this.deviceSupportsRpm(device);
		const results: IPointStatus[] = [];
		const chunks: IObjectId[][] = lodash.chunk(objects, useRpm ? 10 : 1);
		let consecutiveFailures = 0;
		let done = 0;

		for (const chunk of chunks) {
			throwIfCancelled();
			let read: IPointStatus[] | undefined;
			if (useRpm) {
				try {
					read = await this._readPointStatusRpm(address, device.SADR, chunk, options);
				} catch (error: any) {
					if (isFatalReadError(error)) throw error;
				}
			}
			// RPM absent ou refusé pour ce paquet (réponse trop longue…) : propriété par propriété
			if (!read) {
				read = [];
				for (const object of chunk) {
					throwIfCancelled();
					const status = await this._readPointStatusRp(address, device.SADR, object, options);
					read.push(status);
					if (!status.error) consecutiveFailures = 0;
					else consecutiveFailures = await this._checkDeviceAfterFailures(device, ++consecutiveFailures, 2, "point status");
				}
			} else consecutiveFailures = 0;
			results.push(...read);
			done += chunk.length;
			reportProgress({ stage: "pointStatus", done, total: objects.length });
		}
		return results;
	}

	private _statusProperties(type: string | number, { texts, values }: { texts?: boolean; values?: boolean }): number[] {
		const ids = [PropertyIds.PROP_STATUS_FLAGS, PropertyIds.PROP_RELIABILITY];
		if (values) ids.push(PropertyIds.PROP_PRESENT_VALUE);
		if (!texts) return ids;
		if ([3, 4, 5].includes(Number(type))) ids.push(PropertyIds.PROP_ACTIVE_TEXT, PropertyIds.PROP_INACTIVE_TEXT);
		if ([13, 14, 19].includes(Number(type))) ids.push(PropertyIds.PROP_STATE_TEXT);
		return ids;
	}

	private async _readPointStatusRpm(address: string, sadr: any, objects: IObjectId[], options: { texts?: boolean; values?: boolean }): Promise<IPointStatus[]> {
		const request: any[] = objects.map(({ type, instance }) => ({ objectId: { type, instance }, properties: this._statusProperties(type, options).map((id) => ({ id })) }));
		const data: any = await this.readPropertyMultiple(address, sadr, request);
		const byKey = new Map<string, any>((data?.values || []).map((el: any) => [`${el.objectId.type}:${el.objectId.instance}`, el]));
		return objects.map((object) => {
			const status: IPointStatus = { type: Number(object.type), instance: Number(object.instance) };
			const found = byKey.get(`${object.type}:${object.instance}`);
			let readable = 0;
			for (const property of found?.values || []) if (this._setStatusProperty(status, property.id, property.value)) readable++;
			if (!readable) status.error = "aucune propriété d'état lisible";
			return status;
		});
	}

	private async _readPointStatusRp(address: string, sadr: any, object: IObjectId, options: { texts?: boolean; values?: boolean }): Promise<IPointStatus> {
		const status: IPointStatus = { type: Number(object.type), instance: Number(object.instance) };
		let readable = 0;
		let firstError = "";
		for (const id of this._statusProperties(object.type, options)) {
			try {
				const data: any = await this.readProperty(address, sadr, { type: object.type, instance: object.instance }, id);
				if (this._setStatusProperty(status, id, data?.values)) readable++;
			} catch (error: any) {
				if (isFatalReadError(error)) throw error;
				firstError = firstError || error?.message || String(error);
				if (/ERR_TIMEOUT/i.test(firstError)) break; // objet ou automate muet : inutile d'attendre chaque propriété
			}
		}
		if (!readable) status.error = firstError || "aucune propriété d'état lisible";
		return status;
	}

	/** range une propriété lue dans `status` ; false si elle est absente ou en erreur */
	private _setStatusProperty(status: IPointStatus, id: number, raw: any): boolean {
		const values: any[] = Array.isArray(raw) ? raw : [];
		const ERROR_TAG = 105; // erreur d'une propriété dans une réponse ReadPropertyMultiple
		if (values.length === 0 || values.some((v) => v?.type === ERROR_TAG || v?.value?.errorClass !== undefined || v?.value?.type === "BacnetError")) return false;
		const value = values[0]?.value;
		switch (Number(id)) {
			case PropertyIds.PROP_STATUS_FLAGS: {
				const byte = Array.isArray(value?.value) ? value.value[0] : undefined;
				if (typeof byte !== "number") return false;
				status.flags = { inAlarm: !!(byte & 1), fault: !!(byte & 2), overridden: !!(byte & 4), outOfService: !!(byte & 8) };
				return true;
			}
			case PropertyIds.PROP_PRESENT_VALUE:
				if (value === undefined || value === null) return false;
				status.value = this._formatCurrentValue(this._getObjValue(values), status.type);
				return true;
			case PropertyIds.PROP_RELIABILITY:
				if (typeof value !== "number") return false;
				status.reliability = value;
				return true;
			case PropertyIds.PROP_ACTIVE_TEXT:
				status.activeText = String(value ?? "");
				return true;
			case PropertyIds.PROP_INACTIVE_TEXT:
				status.inactiveText = String(value ?? "");
				return true;
			case PropertyIds.PROP_STATE_TEXT:
				status.stateText = values.map((v) => String(v?.value ?? ""));
				return true;
			default:
				return false;
		}
	}

	/** Rend le compteur d'échecs : remis à zéro si l'automate répond encore, sinon la lecture s'arrête. */
	private async _checkDeviceAfterFailures(device: IDevice, failures: number, threshold: number, stage: string): Promise<number> {
		if (failures < threshold) return failures;
		throwIfCancelled();
		if (await this.deviceIsAvailable(device)) return 0;
		throw new DeviceLostError(`Device is not available (${stage} stopped after ${failures} consecutive failure(s))`);
	}

	private async _retryGetObjectDetailWithReadProperty(items: IObjectId[], device: IDevice): Promise<any> {
		const itemsFound: any[] = [];
		let totalFailedCount = 0;

		for (const item of items) {
			throwIfCancelled();
			try {
				const res = await this._getObjectDetailWithReadProperty(device, item, true);
				if (res) itemsFound.push(res);
			} catch (error) {
				totalFailedCount++;
				// paquet en échec puis premier objet aussi : l'automate a peut-être disparu, inutile de tenter les 9 autres
				if (totalFailedCount === 1 && itemsFound.length === 0) await this._checkDeviceAfterFailures(device, 1, 1, "object detail");
			}
		}

		if (totalFailedCount === items.length) throw new Error("Failed to get details for all items");

		return itemsFound;
	}

	public async _getObjectDetailWithReadPropertyMultiple(device: IDevice, objects: IObjectId[], skipAvailabilityCheck: boolean = false): Promise<any[]> {
		try {
			const deviceAddress = this._getRequiredDeviceAddress(device);

			if (!skipAvailabilityCheck) {
				const deviceIsAvailable = await this.deviceIsAvailable(device);
				if (!deviceIsAvailable) throw new Error("Device is not available");
			}

			const requestArray: IRequestArray[] = objects.map((el) => ({
				objectId: JSON.parse(JSON.stringify(el)),
				properties: [{ id: PropertyIds.PROP_OBJECT_NAME }, { id: PropertyIds.PROP_PRESENT_VALUE }, { id: PropertyIds.PROP_DESCRIPTION }, { id: PropertyIds.PROP_OBJECT_TYPE }, { id: PropertyIds.PROP_UNITS }, { id: PropertyIds.PROP_MAX_PRES_VALUE }, { id: PropertyIds.PROP_MIN_PRES_VALUE }, { id: PropertyIds.PROP_BIT_TEXT }],
			}));
			const data = await this.readPropertyMultiple(deviceAddress, device.SADR, requestArray);

			return data.values.map((el) => {
				const { objectId } = el;

				const itemInfo: any = this._buildObjectDetailBaseInfo(device, objectId);

				const formated: any = this._formatProperty(el);

				for (let key in formated) {
					itemInfo[key] = formated[key];
				}

				return itemInfo;
			});
		} catch (error) {
			throw error;
		}
	}

	public async _getObjectDetailWithReadProperty(device: IDevice, objectId: IObjectId, skipAvailabilityCheck: boolean = false): Promise<any> {
		const deviceAddress = this._getRequiredDeviceAddress(device);

		if (!skipAvailabilityCheck) {
			const deviceIsAvailable = await this.deviceIsAvailable(device);
			if (!deviceIsAvailable) throw new Error("Device is not available");
		}

		const properties = [PropertyIds.PROP_OBJECT_NAME, PropertyIds.PROP_PRESENT_VALUE, PropertyIds.PROP_DESCRIPTION, PropertyIds.PROP_OBJECT_TYPE, PropertyIds.PROP_UNITS, PropertyIds.PROP_MAX_PRES_VALUE, PropertyIds.PROP_MIN_PRES_VALUE, PropertyIds.PROP_BIT_TEXT];

		const propertiesLength = properties.length;

		const itemInfo: any = this._buildObjectDetailBaseInfo(device, objectId);

		const failedCount = await this._readObjectPropertiesSequentially(deviceAddress, device.SADR, objectId, properties, itemInfo);

		if (failedCount === propertiesLength) throw new Error("failed to get object details");

		return itemInfo;
	}

	private _hasName(detail: any): boolean {
		const name = detail?.object_name;
		return (typeof name === "string" || typeof name === "number") && String(name).trim() !== "";
	}

	/**
	 * Relit les objets absents de la réponse ou revenus sans nom : une lecture perdue faisait disparaître la variable.
	 * Un objet dont l'automate ne donne toujours pas le nom est rendu tel quel. Ne fait jamais échouer la lecture
	 * (hors annulation) ; s'arrête si l'automate ne répond plus.
	 */
	private async _completeMissingNames(device: IDevice, objects: IObjectId[], details: any[]): Promise<any[]> {
		const keyOf = (type: any, instance: any) => `${type}:${instance}`;
		const found = new Map<string, any>(details.map((detail) => [keyOf(detail.typeId, detail.instance), detail]));
		const missing = objects.filter(({ type, instance }) => !this._hasName(found.get(keyOf(type, instance))));
		if (missing.length === 0) return details;

		const address = this._getRequiredDeviceAddress(device);
		let timeouts = 0;
		let recovered = 0;
		for (let i = 0; i < missing.length && timeouts < this._MAX_NAME_TIMEOUTS; i++) {
			throwIfCancelled();
			const { type, instance } = missing[i];
			const objectId = { type, instance };
			let ok = false;
			try {
				// le nom d'abord : inutile de demander les autres propriétés d'un objet muet
				const read = await this._getPropertyValue(address, device.SADR, objectId, PropertyIds.PROP_OBJECT_NAME);
				timeouts = 0;
				if (this._hasName(read)) {
					let detail = found.get(keyOf(type, instance));
					if (!detail) {
						detail = await this._getObjectDetailWithReadProperty(device, objectId, true);
						details.push(detail);
					}
					detail.object_name = read.object_name;
					recovered++;
					ok = true;
				}
			} catch (error: any) {
				if (isFatalReadError(error)) throw error;
				if (/ERR_TIMEOUT/i.test(error?.message || "")) timeouts++;
			}
			reportProgress({ stage: "objectDetail", done: objects.length, total: objects.length, failed: !ok });
		}
		console.log(`[_getObjectDetail] [${device.address} #${device.deviceId}] ${missing.length} object(s) without name read again: ${recovered} recovered`);
		return details;
	}

	private _capabilityCache = new Map<string, { value: boolean; at: number }>();
	private readonly _CAPABILITY_TTL_MS = 60 * 60 * 1000;

	private _capabilityKey(kind: string, device: IDevice): string {
		return `${kind}|${device.address}|${device.deviceId}|${JSON.stringify(device.SADR || "")}`;
	}

	private _getCachedCapability(kind: string, device: IDevice): boolean | undefined {
		const cached = this._capabilityCache.get(this._capabilityKey(kind, device));
		if (cached && Date.now() - cached.at < this._CAPABILITY_TTL_MS) return cached.value;
		return undefined;
	}

	private _setCachedCapability(kind: string, device: IDevice, value: boolean): boolean {
		this._capabilityCache.set(this._capabilityKey(kind, device), { value, at: Date.now() });
		return value;
	}

	private async deviceAcceptSegmentation(device: IDevice): Promise<boolean> {
		try {
			if (!isNaN(device.segmentation as number)) {
				return [SEGMENTATIONS.SEGMENTATION_BOTH, SEGMENTATIONS.SEGMENTATION_TRANSMIT].indexOf(device.segmentation) !== -1;
			}

			// mise en cache : auparavant la propriété était relue à CHAQUE cycle de polling
			const cached = this._getCachedCapability("segmentation", device);
			if (cached !== undefined) return cached;

			const objectId = { type: ObjectTypes.OBJECT_DEVICE, instance: device.deviceId };
			const propertyId = PropertyIds.PROP_SEGMENTATION_SUPPORTED;
			const formated: any = await this._getPropertyValue(device.address as string, device.SADR, objectId, propertyId);
			const propertyName = this._getPropertyNameByCode(propertyId);
			if (formated && propertyName) {
				const value = formated[propertyName];
				return this._setCachedCapability("segmentation", device, [SEGMENTATIONS.SEGMENTATION_BOTH, SEGMENTATIONS.SEGMENTATION_TRANSMIT].indexOf(value) !== -1);
			}

			return false;
		} catch (error) {
			return false;
		}
	}

	/**
	 * Support de ReadPropertyMultiple, lu dans Protocol_Services_Supported (bit 14).
	 * Auparavant le choix RPM / RP reposait sur la segmentation, qui n'a rien à voir :
	 * un automate sans segmentation peut supporter RPM (et inversement).
	 * Repli sur l'ancienne heuristique si la propriété est illisible.
	 */
	private async deviceSupportsRpm(device: IDevice): Promise<boolean> {
		const cached = this._getCachedCapability("rpm", device);
		if (cached !== undefined) return cached;

		try {
			const objectId = { type: ObjectTypes.OBJECT_DEVICE, instance: device.deviceId };
			const data = await this.readProperty(device.address as string, device.SADR, objectId, PropertyIds.PROP_PROTOCOL_SERVICES_SUPPORTED);
			const bits = data?.values?.[0]?.value;
			if (bits && Array.isArray(bits.value)) {
				const RPM_BIT = 14; // ServicesSupported.READ_PROPERTY_MULTIPLE
				const supported = ((bits.value[RPM_BIT >> 3] || 0) & (1 << (RPM_BIT & 7))) !== 0;
				return this._setCachedCapability("rpm", device, supported);
			}
		} catch (error) {
			this._debug("deviceSupportsRpm", "Protocol_Services_Supported unreadable, falling back to segmentation", { address: device.address, deviceId: device.deviceId });
		}

		// repli non mis en cache : la segmentation a son propre cache (et une nouvelle lecture des services sera tentée)
		return this.deviceAcceptSegmentation(device);
	}

	public async _getChildrenNewValue(device: IDevice, children: Array<IObjectId>): Promise<Array<{ id: string | number; type: string | number; currentValue: any }> | undefined> {
		const useRpm = await this.deviceSupportsRpm(device);

		if (useRpm) return this.getChildrenNewValueWithReadPropertyMultiple(device, children);

		return this.getChildrenNewValueWithReadProperty(device, children);
	}

	public async _getChildrenNewValueWithMetrics(
		device: IDevice,
		children: Array<IObjectId>,
	): Promise<{
		values: Array<{ id: string | number; type: string | number; currentValue: any }> | undefined;
		telemetry: {
			requestedPoints: number;
			firstAttemptSuccesses: number;
			finalSuccesses: number;
			retries: number;
			timedOutPoints: number;
			errorsByCategory: Record<BacnetReadErrorCategory, number>;
			successfulRequestDurationsMs: number[];
		};
		error?: string;
	}> {
		const tracker: BacnetReadTracker = {
			requestedKeys: new Set(children.map((child) => this._readObjectKey(child))),
			firstAttemptSuccessKeys: new Set(),
			finalSuccessKeys: new Set(),
			finalErrorByKey: new Map(),
			retries: 0,
			errorsByCategory: { bacnetError: 0, reject: 0, abort: 0, timeout: 0, localError: 0 },
			successfulRequestDurationsMs: [],
		};

		let values: Array<{ id: string | number; type: string | number; currentValue: any }> | undefined;
		let errorMessage: string | undefined;

		try {
			const useRpm = await this.deviceSupportsRpm(device);
			values = useRpm ? await this.getChildrenNewValueWithReadPropertyMultiple(device, children, tracker) : await this.getChildrenNewValueWithReadProperty(device, children, tracker);
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : String(error);
		}

		for (const key of tracker.requestedKeys) {
			if (tracker.finalSuccessKeys.has(key)) {
				tracker.finalErrorByKey.delete(key);
			} else if (!tracker.finalErrorByKey.has(key)) {
				tracker.finalErrorByKey.set(key, "localError");
				tracker.errorsByCategory.localError++;
			}
		}

		return {
			values,
			telemetry: {
				requestedPoints: children.length,
				firstAttemptSuccesses: tracker.firstAttemptSuccessKeys.size,
				finalSuccesses: tracker.finalSuccessKeys.size,
				retries: tracker.retries,
				timedOutPoints: Array.from(tracker.finalErrorByKey.values()).filter((category) => category === "timeout").length,
				errorsByCategory: tracker.errorsByCategory,
				successfulRequestDurationsMs: tracker.successfulRequestDurationsMs,
			},
			...(errorMessage && { error: errorMessage }),
		};
	}

	private _readObjectKey(object: IObjectId): string {
		return `${object.type}_${object.instance}`;
	}

	private _classifyReadError(error: unknown): BacnetReadErrorCategory {
		const value = error as any;
		const message = [value?.name, value?.message, value?.code, value?.errorClass, value?.errorCode, value?.errClass, value?.errCode]
			.filter((part) => typeof part !== "undefined" && part !== null)
			.join(" ")
			.toLowerCase();

		if (/err_?timeout|timeout/.test(message)) return "timeout";
		if (/\breject\b|reject[-_ ]?pdu/.test(message)) return "reject";
		if (/\babort\b|abort[-_ ]?pdu/.test(message)) return "abort";
		if (value?.errorClass || value?.errorCode || value?.errClass || value?.errCode || /bacnet error|error class|error code/.test(message)) return "bacnetError";
		return "localError";
	}

	private _recordReadSuccess(tracker: BacnetReadTracker | undefined, objects: IObjectId[], startedAt: number, firstAttempt: boolean): void {
		if (!tracker || objects.length === 0) return;

		tracker.successfulRequestDurationsMs.push(Math.max(0, performance.now() - startedAt));
		for (const object of objects) {
			const key = this._readObjectKey(object);
			tracker.finalSuccessKeys.add(key);
			tracker.finalErrorByKey.delete(key);
			if (firstAttempt) tracker.firstAttemptSuccessKeys.add(key);
		}
	}

	private _isBacnetErrorValue(value: any): boolean {
		if (Array.isArray(value)) return value.some((entry) => this._isBacnetErrorValue(entry));
		return !!value && typeof value === "object" && typeof value.errorClass !== "undefined" && typeof value.errorCode !== "undefined";
	}

	private _recordReadError(tracker: BacnetReadTracker | undefined, objects: IObjectId[], error: unknown): void {
		if (!tracker) return;

		const category = this._classifyReadError(error);
		tracker.errorsByCategory[category]++;
		for (const object of objects) tracker.finalErrorByKey.set(this._readObjectKey(object), category);
	}

	private async getChildrenNewValueWithReadPropertyMultiple(device: IDevice, children: Array<IObjectId>, tracker?: BacnetReadTracker): Promise<Array<{ id: string | number; type: string | number; currentValue: any }> | undefined> {
		try {
			const requestArray = children.map((el) => ({ objectId: el, properties: [{ id: PropertyIds.PROP_PRESENT_VALUE }] }));

			const list_chunked = lodash.chunk(requestArray, 50);
			const deviceAddress = this._getRequiredDeviceAddress(device);

			const res: any[] = [];

			while (list_chunked.length > 0) {
				const arr = list_chunked.pop();
				if (!arr) continue;

				const startedAt = performance.now();
				let data: IReadPropertyMultiple;
				let dataFormated: { id: string | number; type: string | number; currentValue: any }[];
				try {
					data = await this.readPropertyMultiple(deviceAddress, device.SADR, arr);
					dataFormated = data.values.map((el) => {
						const value = this._getObjValue(el.values[0].value);
						return {
							id: el.objectId.instance,
							type: el.objectId.type,
							currentValue: this._formatCurrentValue(value, el.objectId.type),
						};
					});
					const successfulObjects = data.values.filter((el) => !this._isBacnetErrorValue(el.values[0]?.value)).map((el) => el.objectId);
					for (const el of data.values) {
						if (this._isBacnetErrorValue(el.values[0]?.value)) this._recordReadError(tracker, [el.objectId], el.values[0].value);
					}
					this._recordReadSuccess(tracker, successfulObjects, startedAt, true);
				} catch (error) {
					this._recordReadError(
						tracker,
						arr.map(({ objectId }) => objectId),
						error,
					);
					throw error;
				}

				res.push(dataFormated);
			}

			return lodash.flattenDeep(res);
		} catch (error) {
			const deviceIdAvailable = await this.deviceIsAvailable(device);
			if (deviceIdAvailable) {
				return this.getChildrenNewValueWithReadProperty(device, children, tracker, true);
			}
			throw error;
		}
	}

	private async getChildrenNewValueWithReadProperty(device: IDevice, children: Array<IObjectId>, tracker?: BacnetReadTracker, isRetry = false): Promise<Array<{ id: string | number; type: string | number; currentValue: any }> | undefined> {
		const successfulReadsByIndex = new Map<number, { id: string | number; type: string | number; currentValue: any }>();

		const deviceAddress = this._getRequiredDeviceAddress(device);
		const concurrency = Math.max(1, Math.min(this._POINT_READ_CONCURRENCY, children.length));
		let nextIndex = 0;
		let attemptedReads = 0;
		let rejectCount = 0;
		let timeoutCount = 0;
		let stopScheduling = false;
		let deviceCheckPromise: Promise<boolean> | null = null;

		const evaluateDeviceAvailabilityAfterTimeout = async (): Promise<void> => {
			if (stopScheduling || timeoutCount < this._TIMEOUTS_BEFORE_DEVICE_CHECK) return;
			if (!deviceCheckPromise) {
				deviceCheckPromise = this.deviceIsAvailable(device)
					.then((available) => {
						this._debug("getChildrenNewValueWithReadProperty", "Timeout threshold reached while reading points", {
							address: device.address,
							deviceId: device.deviceId,
							timeouts: timeoutCount,
							deviceAvailable: available,
						});
						if (!available) stopScheduling = true;
						return available;
					})
					.finally(() => {
						deviceCheckPromise = null;
					});
			}

			await deviceCheckPromise;
		};

		const runWorker = async (): Promise<void> => {
			while (!stopScheduling) {
				const currentIndex = nextIndex;
				nextIndex++;
				if (currentIndex >= children.length) return;

				const sourceChild = children[currentIndex];
				if (!sourceChild) continue;

				const child: any = { ...sourceChild };
				if (isRetry && tracker) tracker.retries++;
				attemptedReads++;
				const startedAt = performance.now();
				try {
					child.id = child.instance;
					const data = await this.readProperty(deviceAddress, device.SADR, child, PropertyIds.PROP_PRESENT_VALUE);
					const value = data.values[0]?.value;
					child.currentValue = this._formatCurrentValue(this._getObjValue(value), child.type);
					successfulReadsByIndex.set(currentIndex, child);
					if (this._isBacnetErrorValue(value)) this._recordReadError(tracker, [child], value);
					else this._recordReadSuccess(tracker, [child], startedAt, !isRetry);
				} catch (error) {
					this._recordReadError(tracker, [child], error);
					rejectCount++;
					if (this._classifyReadError(error) === "timeout") {
						timeoutCount++;
						await evaluateDeviceAvailabilityAfterTimeout();
					}
				}
			}
		};

		await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
		if (deviceCheckPromise) await deviceCheckPromise;

		const res = Array.from(successfulReadsByIndex.entries())
			.sort((first, second) => first[0] - second[0])
			.map(([, value]) => value);

		if (attemptedReads === 0 || (rejectCount === attemptedReads && res.length === 0)) throw new Error("Failed to get values for all children");
		return res;
	}

	/////////////////////////////////////////////////////////////////////
	////                  PILOT BACNET                               ////
	/////////////////////////////////////////////////////////////////////

	public async writeProperty(request: IWriteRequest, releasePriority: boolean = false): Promise<any> {
		this._debug("writeProperty", "Write request start", {
			status: "pending",
			address: request.address,
			deviceId: request.deviceId,
			requestId: request.id,
			objectId: request.objectId,
			propertyId: PropertyIds.PROP_PRESENT_VALUE,
			requestedValue: request.value,
			releasePriority,
		});
		const types = this._getPossibleDataTypes(request.objectId.type);
		let success = false;
		let data = null;
		let lastError: unknown = null;

		while (types.length > 0 && !success) {
			const type = types.shift();
			try {
				if (typeof type === "undefined") throw new Error("No more data types to try");
				this._debug("writeProperty", "Trying BACnet application type", { typeCode: type, typeName: this._getApplicationTagName(type) });
				data = await this._writePropertyWithType(request, type);
				success = true;
				if (releasePriority) await this._releasePriority(request, type);
			} catch (error) {
				this._debug("writeProperty", "Type attempt failed", error);
				// un « type refusé » (Class:2 Code:9) des essais suivants ne doit pas masquer le vrai refus (lecture seule…)
				const isTypeError = (e: unknown) => /Class:2\b.*Code:9\b/.test(String((e as Error)?.message || e));
				if (lastError === null || isTypeError(lastError)) lastError = error;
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
				propertyId: PropertyIds.PROP_PRESENT_VALUE,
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
			propertyId: PropertyIds.PROP_PRESENT_VALUE,
			acknowledgement: data,
		});
		return data;
	}

	private async _writePropertyWithType(request: IWriteRequest, dataType: number): Promise<any> {
		return new Promise(async (resolve, reject) => {
			const client = this.getClient();
			const valueConverted = this._convertValueToBoolean(request.value) ? 1 : 0;
			// NULL relâche la priorité : à ne pas convertir en 0, qui commanderait l'arrêt d'un point tout ou rien
			const release = request.release === true || request.value === null;
			const value = release ? null : dataType === APPLICATION_TAGS.BACNET_APPLICATION_TAG_ENUMERATED ? valueConverted : request.value;
			const sadr = !request.SADR || (typeof request.SADR === "object" && Object.keys(request.SADR).length === 0) ? null : request.SADR;

			const priority = this._getBacnetPriority(request);
			this._debug("_writePropertyWithType", "Sending writeProperty", {
				status: "pending",
				address: request.address,
				deviceId: request.deviceId,
				requestId: request.id,
				objectId: request.objectId,
				propertyId: PropertyIds.PROP_PRESENT_VALUE,
				value: this._summarizeBacnetValue({ type: dataType, value }),
				priority,
			});

			client.writeProperty(request.address, sadr, request.objectId, PropertyIds.PROP_PRESENT_VALUE, [{ type: dataType, value: value }], { priority }, (err: Error, value: any) => {
				if (err) {
					this._debug("_writePropertyWithType", "Write response", {
						status: "error",
						address: request.address,
						requestId: request.id,
						objectId: request.objectId,
						propertyId: PropertyIds.PROP_PRESENT_VALUE,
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
					propertyId: PropertyIds.PROP_PRESENT_VALUE,
					typeCode: dataType,
					typeName: this._getApplicationTagName(dataType),
					acknowledgement: value,
				});
				resolve(value);
			});
		});
	}

	private _convertValueToBoolean(value: string | number | boolean): boolean {
		if (typeof value === "boolean") return value;
		if (typeof value === "number") return value !== 0;
		if (typeof value === "string") {
			const val = value.toLowerCase();

			return val === "true" || val === "1";
		}

		return false;
	}

	private async _releasePriority(request: IWriteRequest, type: number): Promise<void> {
		const requestCopy = JSON.parse(JSON.stringify(request));
		requestCopy.value = null;
		return this._writePropertyWithType(requestCopy, type);
	}

	//////////////////////////////////////////////////////////////////////
	////                             OTHER UTILITIES                  ////
	//////////////////////////////////////////////////////////////////////

	public async _getPropertyValue(address: string, sadr: any, objectId: IObjectId, propertyId: number | string): Promise<any> {
		const data = await this.readProperty(address, sadr, objectId, propertyId);
		const formated: any = this._formatProperty(data);
		return formated;
	}

	public async getDeviceId(address: string, sadr: any): Promise<number> {
		const objectId = { type: ObjectTypes.OBJECT_DEVICE, instance: PropertyIds.MAX_BACNET_PROPERTY_ID };
		const data = await this.readProperty(address, sadr, objectId, PropertyIds.PROP_OBJECT_IDENTIFIER);
		return data.values[0].value.instance;
	}

	public _formatProperty(propertyValue: any): { [key: string]: boolean | string | number } {
		if (propertyValue) {
			const { values, property } = propertyValue;

			const obj: any = {};

			for (const { id, value } of values) {
				const argId = id || property?.id;
				const propertyName = this._getPropertyNameByCode(argId);

				if (propertyName) {
					obj[propertyName] = this._formatCurrentValue(this._getObjValue(value), property?.type);
				}
			}

			if (typeof obj.units !== "undefined") {
				if (typeof obj.units === "object") obj.units = "";
				else obj.units = this._getUnitsByCode(obj.units);
			}

			return obj;
		}

		return {};
	}

	public _getObjValue(value: any): boolean | string | number | any {
		let temp_value = value;

		if (!isValidValue(value) && !isValidValueArray(value) && typeof value !== "object") temp_value = value;
		if (isValidValue(value)) temp_value = value.value;
		if (isValidValueArray(value)) temp_value = value.map((v) => v.value);

		if (Array.isArray(temp_value) && temp_value.length === 1) return temp_value[0];
		return temp_value;

		// return typeof temp_value === "object" ? "" : temp_value;
	}

	public _formatCurrentValue(value: any, type: number | string): boolean | string | number {
		// avant le type : une erreur sur un point tout ou rien serait prise pour l'état 1 (alarme active, par exemple)
		if (!Array.isArray(value) && this._isBacnetErrorValue(value)) return "";

		if ([ObjectTypes.OBJECT_BINARY_INPUT, ObjectTypes.OBJECT_BINARY_OUTPUT, ObjectTypes.OBJECT_BINARY_VALUE, ObjectTypes.OBJECT_BINARY_LIGHTING_OUTPUT].indexOf(type) !== -1) {
			return value ? true : false;
		}

		return value;
	}

	public _getPropertyNameByCode(type: number): string | undefined {
		const property = PropertyNames[type];
		if (property) return property.toLocaleLowerCase().replace("prop_", "");
		return;
	}

	public _getObjectTypeByCode(typeCode: number | string): string | undefined {
		const property = ObjectTypesCode[typeCode];
		if (property) return property.toLocaleLowerCase().replace("object_", "");
		return;
	}

	public _getUnitsByCode(typeCode: number): string | undefined {
		const property = UNITS_TYPES[typeCode];
		if (property) return property.toLocaleLowerCase().replace("units_", "").replace("_", " ");
		return;
	}

	private _getPossibleDataTypes(type: number | string): number[] {
		const analogTypes = new Set([ObjectTypes.OBJECT_ANALOG_INPUT, ObjectTypes.OBJECT_ANALOG_OUTPUT, ObjectTypes.OBJECT_ANALOG_VALUE]);
		const multiStateTypes = new Set([ObjectTypes.OBJECT_MULTI_STATE_INPUT, ObjectTypes.OBJECT_MULTI_STATE_OUTPUT, ObjectTypes.OBJECT_MULTI_STATE_VALUE]);

		const binaryTypes = new Set([ObjectTypes.OBJECT_BINARY_INPUT, ObjectTypes.OBJECT_BINARY_OUTPUT, ObjectTypes.OBJECT_BINARY_VALUE, ObjectTypes.OBJECT_BINARY_LIGHTING_OUTPUT]);

		// Present_Value d'un objet analogique est un REAL (ASHRAE 135 §12.2-12.4).
		// L'ancien ordre UNSIGNED -> SIGNED -> REAL faisait accepter 21.5 encodé en UNSIGNED = 21
		// par les automates tolérants : la consigne était tronquée sans erreur.
		if (analogTypes.has(type)) {
			return [APPLICATION_TAGS.BACNET_APPLICATION_TAG_REAL, APPLICATION_TAGS.BACNET_APPLICATION_TAG_DOUBLE, APPLICATION_TAGS.BACNET_APPLICATION_TAG_UNSIGNED_INT, APPLICATION_TAGS.BACNET_APPLICATION_TAG_SIGNED_INT];
		}

		// Present_Value d'un objet multi-états est un Unsigned
		if (multiStateTypes.has(type)) {
			return [APPLICATION_TAGS.BACNET_APPLICATION_TAG_UNSIGNED_INT];
		}

		if (binaryTypes.has(type)) return [APPLICATION_TAGS.BACNET_APPLICATION_TAG_ENUMERATED, APPLICATION_TAGS.BACNET_APPLICATION_TAG_BOOLEAN];

		return [APPLICATION_TAGS.BACNET_APPLICATION_TAG_OCTET_STRING, APPLICATION_TAGS.BACNET_APPLICATION_TAG_CHARACTER_STRING, APPLICATION_TAGS.BACNET_APPLICATION_TAG_BIT_STRING];
	}

	private _getBacnetPriority(req: any | IWriteRequest): number {
		// if priority is defined in REQ
		if (req.priority && !isNaN(parseInt(req.priority))) return parseInt(req.priority);

		// else if priority is defined in .env
		if (process.env.BACNET_PRIORITY && !isNaN(parseInt(process.env.BACNET_PRIORITY))) return parseInt(process.env.BACNET_PRIORITY);

		// else use low priority
		return 16;
	}
}

const BacnetUtilities = BacnetUtilitiesClass.getInstance();
export default BacnetUtilities;
export { BacnetUtilities };
