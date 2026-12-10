/**
 * Parses CURLOPT_RESOLVE entries: "host:port:addr[,addr…]", IPv6 addresses in brackets.
 * Unreadable addresses are skipped; an entry with no readable address pins nothing for its host.
 * @param {string[]} pin
 * @returns {{ map: Map<string, string[]>, all: Uint8Array[] }} "host:port" (lower-case host) → addresses
 */
export function parsePins(pin: string[]): {
    map: Map<string, string[]>;
    all: Uint8Array[];
};
/** @typedef {import('../../http/transport.js').OutRequest} OutRequest */
/** @typedef {import('../../http/transport.js').OutResponse} OutResponse */
/** @typedef {OutResponse & { bytes?: Uint8Array }} NodeOutResponse */
/** POST responses are capped here unless the request sets maxBytes (not in PHP: a memory guard). */
export const POST_MAX_BYTES: 8000000;
/** cURL error numbers used in `error` (curl/curl.h). */
export const CURL: Readonly<{
    UNSUPPORTED_PROTOCOL: 1;
    URL_MALFORMAT: 3;
    COULDNT_RESOLVE_HOST: 6;
    COULDNT_CONNECT: 7;
    OPERATION_TIMEDOUT: 28;
    SSL_CONNECT_ERROR: 35;
    GOT_NOTHING: 52;
    SEND_ERROR: 55;
    RECV_ERROR: 56;
    PEER_FAILED_VERIFICATION: 60;
    BAD_CONTENT_ENCODING: 61;
}>;
/** A refused connected address (spec 5.2). */
export const ADDRESS_NOT_ALLOWED: "address not allowed";
/**
 * NodeTransport: the Node runtime's Transport (spec 5.2). Stateless; one connection per request.
 */
export class NodeTransport {
    /**
     * @param {NodeTransportOptions} [opts]
     */
    constructor(opts?: NodeTransportOptions);
    /**
     * @param {OutRequest} req
     * @returns {Promise<NodeOutResponse>}
     */
    send(req: OutRequest): Promise<NodeOutResponse>;
    #private;
}
export type NodeTransportOptions = {
    /**
     * extra trusted CA certificates (added to Node's
     * bundled roots, which stay trusted). For a private CA or a test server; verification stays on.
     */
    ca?: string | Buffer<ArrayBufferLike> | (string | Buffer<ArrayBufferLike>)[] | undefined;
    /**
     * how unpinned host names are resolved
     * (default: the system resolver, all addresses, as cURL does)
     */
    lookup?: ((host: string) => Promise<string[]>) | undefined;
};
export type OutRequest = import("../../http/transport.js").OutRequest;
export type OutResponse = import("../../http/transport.js").OutResponse;
export type NodeOutResponse = OutResponse & {
    bytes?: Uint8Array;
};
