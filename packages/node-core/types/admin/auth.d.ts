export type YuzuRequest = import("../http/request.js").YuzuRequest;
export type Auth = {
    /**
     * 'password' (built-in login) or 'host' (the host's own login)
     */
    mode: () => "password" | "host";
    /**
     * the logged-in admin's display name, or null
     */
    user: (request: YuzuRequest) => Promise<string | null>;
    /**
     * the X-Yuzu-CSRF token for writes, or null when not logged in
     */
    csrfToken: (request: YuzuRequest) => Promise<string | null>;
    /**
     * the request carries a valid CSRF token for this session
     */
    csrfValid: (request: YuzuRequest) => Promise<boolean>;
};
