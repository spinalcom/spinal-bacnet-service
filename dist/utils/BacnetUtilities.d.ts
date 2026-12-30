import bacnet from "bacstack";
import { IDevice, IDiscoverDevicesOptions, IObjectId, IReadPropertyMultiple, IRequestArray, IReadProperty, IWriteRequest, IPointStatus } from "../Interfaces";
import { EventEmitter } from "node:events";
import { CLIENT_RESET_EVENT } from "./constants";
type BacnetReadErrorCategory = "bacnetError" | "reject" | "abort" | "timeout" | "localError";
interface PingResult {
    reachable: boolean;
    responseTimeMs: number | null;
}
/** L'automate ne répond plus en cours de lecture : la lecture entière s'arrête. */
export declare class DeviceLostError extends Error {
    constructor(message: string);
}
declare class BacnetUtilitiesClass extends EventEmitter {
    private static instance;
    private _client;
    private readonly _DISCOVERY_WAIT_MS;
    private readonly _POINT_READ_CONCURRENCY;
    private readonly _TIMEOUTS_BEFORE_DEVICE_CHECK;
    /** borne de sécurité de la lecture élément par élément (aucun automate réel n'en approche) */
    private readonly _MAX_OBJECT_LIST_ITEMS;
    /** au-delà de cette proportion d'éléments illisibles, la liste est considérée comme non fiable */
    private readonly _MAX_FRAGMENT_FAILURE_RATIO;
    /**
     * Automate perdu en cours de lecture : après un paquet ou un objet illisible (chacun coûte déjà plusieurs
     * délais réseau), ou après quelques éléments d'Object_List illisibles de suite, on revérifie qu'il répond
     * (une lecture, immédiate s'il est en ligne) ; s'il ne répond plus, la lecture s'arrête au lieu d'enchaîner
     * les délais réseau jusqu'au plafond de la requête.
     */
    private readonly _LOST_DEVICE_DETAIL_STEPS;
    /** relecture des noms manquants : abandon après ce nombre de délais dépassés d'affilée */
    private readonly _MAX_NAME_TIMEOUTS;
    private readonly _LOST_DEVICE_LIST_ITEMS;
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
    /**
     * Who-Is en broadcast. Sans IP définie, un Who-Is part aussi vers le broadcast de chaque interface : 255.255.255.255
     * ne sort que par l'interface de la route par défaut. Une interface en échec (événement « error ») n'arrête pas les autres.
     */
    private _sendBroadcastWhoIs;
    private _registerForeignForDiscovery;
    private _readPropertyWithClient;
    private _extractFirstReadPropertyValue;
    private _isValidDeviceName;
    private _ensureDiscoveredDeviceName;
    private _filterUnresponsiveDiscoveredDevices;
    private _discoverDeviceByReadProperty;
    /** nombre de cibles sondées en parallèle à la fin d'une découverte unicast */
    private readonly _DISCOVERY_PROBE_CONCURRENCY;
    /**
     * Sonde ReadProperty des cibles unicast qui n'ont pas répondu au Who-Is.
     * Auparavant séquentielle : ~6 s par adresse muette, soit plus de 7 min pour 70 adresses.
     * Maintenant par lots de _DISCOVERY_PROBE_CONCURRENCY, avec progression et arrêt sur annulation.
     */
    private _fallbackUnicastDiscoveryWithReadProperty;
    /** Exécute worker sur chaque élément, au plus `concurrency` à la fois ; la première erreur interrompt les suivants. */
    private _runWithConcurrency;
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
    /**
     * Taille maximale de paquet demandée aux automates dont les grandes réponses se perdent (clé : adresse + SADR).
     * `maxApdu` absent : la réduction a été essayée sans succès, inutile de la retenter à chaque lecture.
     */
    private _packetLimits;
    private readonly _PACKET_LIMIT_TTL_MS;
    private readonly _PACKET_RETRY_PAUSE_MS;
    private readonly _REDUCED_MAX_APDU;
    /** automates lus en paquets réduits (santé du service) : le réseau perd leurs grandes réponses */
    reducedPacketDevices(): {
        address: string;
        maxBytes: number;
    }[];
    /** La réponse peut-elle dépasser 1024 octets ? Estimation : une propriété texte ~64 octets, les autres ~16. */
    private _mayExceedReducedPacket;
    /**
     * Un VPN ou un tunnel peut perdre les paquets de ~1500 octets : l'automate répond, mais sa réponse n'arrive
     * jamais et la lecture finit en ERR_TIMEOUT. Une lecture à grande réponse sans réponse est donc retentée une
     * fois en 1024 octets ; si elle passe, la limite est retenue pour les lectures suivantes de cet automate.
     * Les petites lectures ne sont pas retentées : un automate éteint ne coûte pas plus cher au polling.
     */
    private _readWithPacketLimit;
    readPropertyMultiple(address: string, sadr: any, requestArray: IRequestArray | IRequestArray[]): Promise<IReadPropertyMultiple>;
    private _sendReadPropertyMultiple;
    readProperty(address: string, sadr: any, objectId: IObjectId, propertyId: number | string, clientOptions?: any): Promise<IReadProperty>;
    private _sendReadProperty;
    deviceIsAvailable(device: IDevice): Promise<boolean>;
    _getDeviceObjectList(device: IDevice, SENSOR_TYPES: Array<number>, getListUsingFragment?: boolean): Promise<IObjectId[]>;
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
    getItemListByFragment(device: IDevice, objectId: IObjectId): Promise<IObjectId[]>;
    private _readObjectListLength;
    private _readObjectListItem;
    /** éléments d'Object_List demandés par requête : réduit si l'automate refuse, 1 = élément par élément */
    private readonly _OBJECT_LIST_BATCHES;
    /**
     * Lit plusieurs éléments d'Object_List en une requête (ReadPropertyMultiple avec index). Rend les éléments par
     * index ; ceux que l'automate n'a pas donnés sont absents. Rejette si la réponse n'est pas celle demandée.
     */
    private _readObjectListBatch;
    private _readObjectListByIndex;
    private _readObjectListUntilEnd;
    private _dedupeObjectList;
    _getObjectDetail(device: IDevice, objects: IObjectId[]): Promise<{
        [key: string]: string | boolean | number;
    }[]>;
    /**
     * État réel des objets : Status_Flags (alarme, défaut, forcé localement, hors service) et Reliability.
     * `texts` : lit aussi les libellés des états (State_Text, Active_Text, Inactive_Text).
     * `values` : lit aussi Present_Value, dans la même requête.
     * Une propriété absente de l'objet n'est pas une erreur : elle est simplement omise.
     */
    getPointStatus(device: IDevice, objects: IObjectId[], options?: {
        texts?: boolean;
        values?: boolean;
    }): Promise<IPointStatus[]>;
    private _statusProperties;
    private _readPointStatusRpm;
    private _readPointStatusRp;
    /** range une propriété lue dans `status` ; false si elle est absente ou en erreur */
    private _setStatusProperty;
    /** Rend le compteur d'échecs : remis à zéro si l'automate répond encore, sinon la lecture s'arrête. */
    private _checkDeviceAfterFailures;
    private _retryGetObjectDetailWithReadProperty;
    _getObjectDetailWithReadPropertyMultiple(device: IDevice, objects: IObjectId[], skipAvailabilityCheck?: boolean): Promise<any[]>;
    _getObjectDetailWithReadProperty(device: IDevice, objectId: IObjectId, skipAvailabilityCheck?: boolean): Promise<any>;
    private _hasName;
    /**
     * Relit les objets absents de la réponse ou revenus sans nom : une lecture perdue faisait disparaître la variable.
     * Un objet dont l'automate ne donne toujours pas le nom est rendu tel quel. Ne fait jamais échouer la lecture
     * (hors annulation) ; s'arrête si l'automate ne répond plus.
     */
    private _completeMissingNames;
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
