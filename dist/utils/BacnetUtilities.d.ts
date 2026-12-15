import bacnet from "bacstack";
import { IDevice, IDiscoverDevicesOptions, IObjectId, IReadPropertyMultiple, IRequestArray, IReadProperty, IWriteRequest } from "../Interfaces";
import { EventEmitter } from "node:events";
import { CLIENT_RESET_EVENT } from "./constants";
type BacnetReadErrorCategory = "bacnetError" | "reject" | "abort" | "timeout" | "localError";
interface PingResult {
    reachable: boolean;
    responseTimeMs: number | null;
}
declare class BacnetUtilitiesClass extends EventEmitter {
    private static instance;
    private _client;
    private readonly _DISCOVERY_WAIT_MS;
    private readonly _POINT_READ_CONCURRENCY;
    private readonly _TIMEOUTS_BEFORE_DEVICE_CHECK;
    private _debug;
    private _getApplicationTagName;
    private _summarizeBacnetValue;
    private _summarizeReadPropertyResponse;
    private _summarizeReadPropertyMultipleResponse;
    private _toValidPort;
    private _toValidTimeout;
    private _toValidTtl;
    private _toValidDeviceId;
    private _configureForeignDeviceRegistration;
    private _resolveDiscoverClientOptions;
    pingDevice(host: string): Promise<PingResult>;
    private _toDiscoveryMapKey;
    private _mapIAmDevice;
    private _getDiscoverTargets;
    private _getUnicastTargets;
    private _runTargetedDiscovery;
    private _registerForeignForDiscovery;
    private _readPropertyWithClient;
    private _extractFirstReadPropertyValue;
    private _isValidDeviceName;
    private _ensureDiscoveredDeviceName;
    private _filterUnresponsiveDiscoveredDevices;
    private _discoverDeviceByReadProperty;
    private _fallbackUnicastDiscoveryWithReadProperty;
    private _getRequiredDeviceAddress;
    private _buildObjectDetailBaseInfo;
    private _readDeviceObjectList;
    private _recoverDeviceObjectListFromError;
    private _readObjectPropertiesSequentially;
    private constructor();
    static getInstance(): BacnetUtilitiesClass;
    createNewBacnetClient(timeout?: number): bacnet;
    getClient(): bacnet;
    discoverDevices(options?: IDiscoverDevicesOptions): Promise<IDevice[]>;
    private _listenClientErrorEvent;
    [CLIENT_RESET_EVENT](): bacnet;
    readPropertyMultiple(address: string, sadr: any, requestArray: IRequestArray | IRequestArray[]): Promise<IReadPropertyMultiple>;
    readProperty(address: string, sadr: any, objectId: IObjectId, propertyId: number | string, clientOptions?: any): Promise<IReadProperty>;
    deviceIsAvailable(device: IDevice): Promise<boolean>;
    _getDeviceObjectList(device: IDevice, SENSOR_TYPES: Array<number>, getListUsingFragment?: boolean): Promise<IObjectId[]>;
    getItemListByFragment(device: IDevice, objectId: IObjectId): Promise<IObjectId[]>;
    _getObjectDetail(device: IDevice, objects: IObjectId[]): Promise<{
        [key: string]: string | boolean | number;
    }[]>;
    private _retryGetObjectDetailWithReadProperty;
    _getObjectDetailWithReadPropertyMultiple(device: IDevice, objects: IObjectId[], skipAvailabilityCheck?: boolean): Promise<any[]>;
    _getObjectDetailWithReadProperty(device: IDevice, objectId: IObjectId, skipAvailabilityCheck?: boolean): Promise<any>;
    private _capabilityCache;
    private readonly _CAPABILITY_TTL_MS;
    private _capabilityKey;
    private _getCachedCapability;
    private _setCachedCapability;
    private deviceAcceptSegmentation;
    /**
     * Support de ReadPropertyMultiple, lu dans Protocol_Services_Supported (bit 14).
     * Auparavant le choix RPM / RP reposait sur la segmentation, qui n'a rien à voir :
     * un automate sans segmentation peut supporter RPM (et inversement).
     * Repli sur l'ancienne heuristique si la propriété est illisible.
     */
    private deviceSupportsRpm;
    _getChildrenNewValue(device: IDevice, children: Array<IObjectId>): Promise<Array<{
        id: string | number;
        type: string | number;
        currentValue: any;
    }> | undefined>;
    _getChildrenNewValueWithMetrics(device: IDevice, children: Array<IObjectId>): Promise<{
        values: Array<{
            id: string | number;
            type: string | number;
            currentValue: any;
        }> | undefined;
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
    }>;
    private _readObjectKey;
    private _classifyReadError;
    private _recordReadSuccess;
    private _isBacnetErrorValue;
    private _recordReadError;
    private getChildrenNewValueWithReadPropertyMultiple;
    private getChildrenNewValueWithReadProperty;
    writeProperty(request: IWriteRequest, releasePriority?: boolean): Promise<any>;
    private _writePropertyWithType;
    private _convertValueToBoolean;
    private _releasePriority;
    _getPropertyValue(address: string, sadr: any, objectId: IObjectId, propertyId: number | string): Promise<any>;
    getDeviceId(address: string, sadr: any): Promise<number>;
    _formatProperty(propertyValue: any): {
        [key: string]: boolean | string | number;
    };
    _getObjValue(value: any): boolean | string | number | any;
    _formatCurrentValue(value: any, type: number | string): boolean | string | number;
    _getPropertyNameByCode(type: number): string | undefined;
    _getObjectTypeByCode(typeCode: number | string): string | undefined;
    _getUnitsByCode(typeCode: number): string | undefined;
    private _getPossibleDataTypes;
    private _getBacnetPriority;
}
declare const BacnetUtilities: BacnetUtilitiesClass;
export default BacnetUtilities;
export { BacnetUtilities };
