/* Generated from docs/phase-4/openapi/fibercore-v1.yaml by scripts/generate.mjs. Do not edit: run `npm run generate`. */
export interface paths {
    "/auth/login": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Log in with email and password
         * @description Returns tokens directly, or an MFA challenge when the user has MFA enabled.
         *     Browser clients get the refresh token as an `HttpOnly; Secure; SameSite=Strict` cookie
         *     scoped to `/api/v1/auth`. Non-browser clients get it in the body.
         */
        post: operations["login"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/mfa/verify": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Complete login with a TOTP or recovery code */
        post: operations["verifyMfa"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/refresh": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Rotate the refresh token and get a new access token
         * @description Send the refresh token from the cookie (browsers must also send the header
         *     `X-Requested-With: fibercore`) or in the body. Each refresh token works once. Presenting a used
         *     token revokes the whole session (reuse detection).
         */
        post: operations["refreshToken"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/logout": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Revoke the current session */
        post: operations["logout"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** The authenticated principal, tenant and effective permissions */
        get: operations["getCurrentPrincipal"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Change the signed-in user's display name, language or time zone
         * @description Users only (FC-P9-004). `locale` is a BCP 47 tag such as `en` or `ar`; null means the browser's language.
         */
        patch: operations["updateOwnPreferences"];
        trace?: never;
    };
    "/auth/views": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Saved views for one UI page (own first, then those shared in the tenant) */
        get: operations["listSavedViews"];
        put?: never;
        /** Save the current filters and columns of a page under a name */
        post: operations["createSavedView"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/views/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete one of your views */
        delete: operations["deleteSavedView"];
        options?: never;
        head?: never;
        /** Rename, re-save, share or unshare one of your views */
        patch: operations["updateSavedView"];
        trace?: never;
    };
    "/ui/config": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Runtime settings for the web UI (map tile server) */
        get: operations["getUiConfig"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api-keys": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List API keys */
        get: operations["listApiKeys"];
        put?: never;
        /** Create an API key (the secret is shown once) */
        post: operations["createApiKey"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api-keys/{api_key_id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                api_key_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Revoke an API key */
        delete: operations["revokeApiKey"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/sites": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List sites */
        get: operations["listSites"];
        put?: never;
        /** Create a site */
        post: operations["createSite"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/sites/{site_id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                site_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        /** Get a site */
        get: operations["getSite"];
        put?: never;
        post?: never;
        /** Delete a site (only when nothing references it) */
        delete: operations["deleteSite"];
        options?: never;
        head?: never;
        /** Update a site (JSON Merge Patch) */
        patch: operations["updateSite"];
        trace?: never;
    };
    "/olts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List OLTs */
        get: operations["listOlts"];
        put?: never;
        /**
         * Add an OLT
         * @description Creates the OLT record. Credentials are given inline (stored encrypted, never returned) or by
         *     `credential_set_id`. With `auto_discover: true` (the default) a detection and inventory-sync job
         *     starts, and its ID is in the `X-FiberCore-Job` header.
         */
        post: operations["createOlt"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/test-connection": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Test reachability, credentials and driver detection before saving */
        post: operations["testOltConnection"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{olt_id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        /** Get an OLT */
        get: operations["getOlt"];
        put?: never;
        post?: never;
        /** Remove an OLT from management (device configuration is not changed) */
        delete: operations["deleteOlt"];
        options?: never;
        head?: never;
        /** Update an OLT */
        patch: operations["updateOlt"];
        trace?: never;
    };
    "/olts/{olt_id}/sync": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Synchronize inventory, profiles and optionally existing ONUs */
        post: operations["syncOlt"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{olt_id}/ports": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List OLT ports (PON and uplink) with live counters */
        get: operations["listOltPorts"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{olt_id}/capabilities": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Operations supported on this OLT (from its driver) */
        get: operations["getOltCapabilities"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{olt_id}/metrics": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** OLT health time series (CPU, memory, temperature) */
        get: operations["getOltMetrics"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{olt_id}/backups": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List configuration snapshots of an OLT */
        get: operations["listOltBackups"];
        put?: never;
        /** Take a configuration backup now */
        post: operations["backupOlt"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{olt_id}/backups/{snapshot_id}/content": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Download configuration text */
        get: operations["getOltBackupContent"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{olt_id}/backups/diff": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Unified diff between two snapshots */
        get: operations["diffOltBackups"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List ONUs
         * @description Every filter is backed by an index. Array filters are comma-separated (`oper_state=los,offline`).
         *     For fuzzy text, use `/search`.
         */
        get: operations["listOnus"];
        put?: never;
        /**
         * Authorize and provision an ONU
         * @description Creates the ONU (`provisioning_status: provisioning`) and starts a provisioning job:
         *     intent → plan → apply → verify → rollback on failure (FR-PRV-001…006).
         *     With `?dry_run=true` nothing is created and the plan comes back with status 200.
         */
        post: operations["provisionOnu"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus/{onu_id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        /** Get an ONU */
        get: operations["getOnu"];
        put?: never;
        post?: never;
        /** Deauthorize the ONU on the device and remove it */
        delete: operations["deleteOnu"];
        options?: never;
        head?: never;
        /**
         * Update ONU metadata (description, external_ref, location, tags, custom fields)
         * @description Metadata only. Fields that also live on the device (such as `description`) are pushed by a background job.
         */
        patch: operations["updateOnu"];
        trace?: never;
    };
    "/onus/{onu_id}/enable": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Enable (admin-up) an ONU */
        post: operations["enableOnu"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus/{onu_id}/disable": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Disable (admin-down) an ONU */
        post: operations["disableOnu"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus/{onu_id}/suspend": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Suspend service according to the tenant's suspend policy (e.g. non-payment) */
        post: operations["suspendOnu"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus/{onu_id}/resume": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Resume a suspended ONU */
        post: operations["resumeOnu"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus/{onu_id}/reboot": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Reboot an ONU */
        post: operations["rebootOnu"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus/{onu_id}/factory-reset": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Factory-reset an ONU (driver or ACS support required) */
        post: operations["factoryResetOnu"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus/{onu_id}/metrics": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** ONU optical or traffic time series */
        get: operations["getOnuMetrics"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus/{onu_id}/read-optical": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Take a fresh optical reading now
         * @description Queues one optical poll of the ONU's OLT (FC-P9-004). A poll already queued or running, or one that finished in the last 20 seconds, is returned instead, so repeated requests never load the device. Read the ONU again when the job has finished.
         */
        post: operations["readOnuOpticalNow"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus/{onu_id}/state-history": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Operational state transitions */
        get: operations["getOnuStateHistory"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/discovery/unauthorized-onus": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** ONUs seen on PON ports but not authorized */
        get: operations["listUnauthorizedOnus"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/discovery/unauthorized-onus/{unauthorized_onu_id}/authorize": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Authorize a discovered ONU using a service template (one-click flow) */
        post: operations["authorizeDiscoveredOnu"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/discovery/unauthorized-onus/{unauthorized_onu_id}/ignore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Hide a discovered ONU from the feed for a while */
        post: operations["ignoreDiscoveredOnu"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/expected-onus": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Pre-registered ONUs (zero-touch provisioning) */
        get: operations["listExpectedOnus"];
        put?: never;
        /** Pre-register an ONU to be provisioned automatically when it appears */
        post: operations["createExpectedOnu"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/expected-onus/{expected_onu_id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                expected_onu_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        /** Get a pre-registration */
        get: operations["getExpectedOnu"];
        put?: never;
        post?: never;
        /** Cancel a pre-registration that is still waiting */
        delete: operations["cancelExpectedOnu"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/service-templates": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List service templates */
        get: operations["listServiceTemplates"];
        put?: never;
        /** Create a service template (with its first version) */
        post: operations["createServiceTemplate"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/service-templates/{template_id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                template_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        /** Get a service template with its current version */
        get: operations["getServiceTemplate"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** Rename or describe a service template */
        patch: operations["updateServiceTemplate"];
        trace?: never;
    };
    "/service-templates/{template_id}/versions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Publish a new immutable version (existing ONUs keep theirs until a rollout runs) */
        post: operations["createServiceTemplateVersion"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/bandwidth-profiles": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List bandwidth profiles */
        get: operations["listBandwidthProfiles"];
        put?: never;
        /** Create a bandwidth profile */
        post: operations["createBandwidthProfile"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/vlans": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List VLANs */
        get: operations["listVlans"];
        put?: never;
        /** Create a VLAN */
        post: operations["createVlan"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/jobs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List jobs */
        get: operations["listJobs"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/jobs/{job_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get a job (supports long-polling with `wait`) */
        get: operations["getJob"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/jobs/{job_id}/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Cancel a queued job, or stop a running one at the next step boundary (with rollback) */
        post: operations["cancelJob"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/alarms": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List alarms */
        get: operations["listAlarms"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/alarms/{alarm_id}/acknowledge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Acknowledge an alarm */
        post: operations["acknowledgeAlarm"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/alarms/{alarm_id}/clear": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Manually clear an alarm */
        post: operations["clearAlarm"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/incidents": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List incidents (correlated faults) */
        get: operations["listIncidents"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/incidents/{incident_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get an incident */
        get: operations["getIncident"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/incidents/{incident_id}/affected-onus": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** ONUs affected by an incident, with their external references */
        get: operations["listIncidentAffectedOnus"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/incidents/{incident_id}/acknowledge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Acknowledge an incident (and its child alarms) */
        post: operations["acknowledgeIncident"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/webhooks": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List webhook endpoints */
        get: operations["listWebhooks"];
        put?: never;
        /** Register a webhook endpoint (the signing secret is shown once) */
        post: operations["createWebhook"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/webhooks/{webhook_id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                webhook_id: components["parameters"]["WebhookId"];
            };
            cookie?: never;
        };
        /** Get a webhook endpoint */
        get: operations["getWebhook"];
        put?: never;
        post?: never;
        /** Delete a webhook endpoint */
        delete: operations["deleteWebhook"];
        options?: never;
        head?: never;
        /** Update a webhook endpoint (including pause/resume through `status`) */
        patch: operations["updateWebhook"];
        trace?: never;
    };
    "/webhooks/{webhook_id}/rotate-secret": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Issue a new signing secret; the old one stays valid for an overlap period */
        post: operations["rotateWebhookSecret"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/webhooks/{webhook_id}/test": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Send a signed `fibercore.ping` event now and report the result */
        post: operations["testWebhook"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/webhooks/{webhook_id}/deliveries": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Delivery log */
        get: operations["listWebhookDeliveries"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/webhooks/{webhook_id}/deliveries/{delivery_id}/redeliver": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Queue a delivery again (same event ID; receivers deduplicate on it) */
        post: operations["redeliverWebhook"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/search": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Global type-ahead search across ONUs, OLTs, sites, splitters and ODN nodes
         * @description Each result type needs its own read permission (onu:read, olt:read, site:read, odn:read) and follows OLT or site scope.
         */
        get: operations["search"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/openapi.json": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * This OpenAPI document, for this build (planned operations left out)
         * @description Public. Swagger UI for it is at `/api/docs/`.
         */
        get: operations["getOpenApiDocument"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/event-types": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Catalogue of webhook / real-time event types with data schema references */
        get: operations["listEventTypes"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{olt_id}/backups/{snapshot_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** One configuration snapshot */
        get: operations["getOltBackup"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/webhooks/{webhook_id}/deliveries/{delivery_id}/attempts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Attempts of one delivery (request headers without secrets, response excerpt, latency, error) */
        get: operations["listWebhookAttempts"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/warehouses": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List warehouses with their stock counts
         * @description Stock permissions are granted tenant-wide (D146); a site- or OLT-scoped grant answers 403.
         */
        get: operations["listWarehouses"];
        put?: never;
        /** Create a warehouse */
        post: operations["createWarehouse"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/warehouses/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        /** Get a warehouse */
        get: operations["getWarehouse"];
        put?: never;
        post?: never;
        /**
         * Delete a warehouse that never held stock
         * @description A warehouse that appears in the movement ledger is kept (409); rename it instead.
         */
        delete: operations["deleteWarehouse"];
        options?: never;
        head?: never;
        /** Rename a warehouse or move it to another site */
        patch: operations["updateWarehouse"];
        trace?: never;
    };
    "/technicians": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List technicians with the number of stock items they hold */
        get: operations["listTechnicians"];
        put?: never;
        /** Add a technician, optionally linked to a user */
        post: operations["createTechnician"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/technicians/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        /** Get a technician */
        get: operations["getTechnician"];
        put?: never;
        post?: never;
        /**
         * Delete a technician who appears in no stock or splice record
         * @description Otherwise 409; set active to false instead.
         */
        delete: operations["deleteTechnician"];
        options?: never;
        head?: never;
        /** Change a technician; deactivate one who holds no stock */
        patch: operations["updateTechnician"];
        trace?: never;
    };
    "/stock-items": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List stock items, newest first
         * @description Quantity rows emptied by movements are left out unless include_empty is true.
         */
        get: operations["listStockItems"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/stock-items/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        /** Get a stock item with its movements (its asset history) */
        get: operations["getStockItem"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Correct an item's SKU, model or notes
         * @description Place, status and quantity change only through movements. The SKU of quantity stock is fixed.
         */
        patch: operations["updateStockItem"];
        trace?: never;
    };
    "/stock-movements": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** The stock ledger, newest first */
        get: operations["listStockMovements"];
        put?: never;
        /**
         * Receive, transfer, issue, return, install, send to RMA or scrap stock
         * @description One request is one movement (a receive is one per line), applied in one transaction.
         *
         *     | type | needs | from | to |
         *     |---|---|---|---|
         *     | receive | warehouse_id, items | — | in_stock |
         *     | transfer | stock_item_id, warehouse_id | in_stock | in_stock |
         *     | issue | stock_item_id, technician_id | in_stock | issued |
         *     | return | stock_item_id, warehouse_id | issued (installed, rma: serialised only) | in_stock |
         *     | install | stock_item_id, optional onu_id | in_stock, issued | installed |
         *     | rma | stock_item_id (serialised only) | in_stock, issued, installed | rma |
         *     | scrap | stock_item_id | anything but scrapped | scrapped |
         *
         *     Serialised items move whole. Quantity stock moves `quantity` (default: all of the row); the destination row for the SKU and place
         *     absorbs it, and installed or scrapped quantity leaves the ledger. A move from the wrong status answers 409.
         *     ONUs provisioned or imported, and SFPs found by an OLT sync, are installed automatically by serial (`automatic: true`).
         */
        post: operations["createStockMovement"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/sfp-modules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** SFP modules seen in OLT ports, with the stock item each is linked to */
        get: operations["listSfpModules"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/sfp-modules/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get an SFP module with its asset history */
        get: operations["getSfpModule"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/odn/odf-ports": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Ports of the patch panels in a node */
        get: operations["listOdfPorts"];
        put?: never;
        /**
         * Add a run of ports to a panel
         * @description Ports go on odf, cabinet, fdt, fat, building and other nodes. Numbers are unique per panel.
         */
        post: operations["createOdfPorts"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/odn/odf-ports/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove a port */
        delete: operations["deleteOdfPort"];
        options?: never;
        head?: never;
        /**
         * Label a port, terminate a fibre on it or patch an OLT port to it
         * @description The fibre's cable must end at the port's node, and that fibre end must be neither spliced nor terminated there already.
         *     An OLT port is patched to one panel port. Connecting a free port marks it used and disconnecting everything frees it,
         *     unless status is given.
         */
        patch: operations["updateOdfPort"];
        trace?: never;
    };
    "/odn/splices": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Splices in a node, on a fibre or on a cable
         * @description Give at least one of node_id, fiber_id and cable_id.
         */
        get: operations["listSplices"];
        put?: never;
        /**
         * Record a fibre-to-fibre splice in a closure
         * @description Both cables must end at the node; each fibre end is spliced or terminated once per node. Free fibres become used.
         */
        post: operations["createSplice"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/odn/splices/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove a splice */
        delete: operations["deleteSplice"];
        options?: never;
        head?: never;
        /** Record loss, date, technician or notes of a splice */
        patch: operations["updateSplice"];
        trace?: never;
    };
    "/odn/nodes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List nodes (filters, code search, bbox for nodes) */
        get: operations["listOdnNodes"];
        put?: never;
        /** Create a node */
        post: operations["createOdnNode"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/odn/nodes/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get a node */
        get: operations["getOdnNode"];
        put?: never;
        post?: never;
        /** Delete a node (409 while still in use) */
        delete: operations["deleteOdnNode"];
        options?: never;
        head?: never;
        /** Change a node */
        patch: operations["updateOdnNode"];
        trace?: never;
    };
    "/odn/splitters": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List splitters (filters, code search, bbox for nodes) */
        get: operations["listOdnSplitters"];
        put?: never;
        /** Create a splitter */
        post: operations["createOdnSplitter"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/odn/splitters/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get a splitter */
        get: operations["getOdnSplitter"];
        put?: never;
        post?: never;
        /** Delete a splitter (409 while still in use) */
        delete: operations["deleteOdnSplitter"];
        options?: never;
        head?: never;
        /** Change a splitter */
        patch: operations["updateOdnSplitter"];
        trace?: never;
    };
    "/odn/cables": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List cables (filters, code search, bbox for nodes) */
        get: operations["listOdnCables"];
        put?: never;
        /** Create a cable (its fibres are created and coloured TIA-598) */
        post: operations["createOdnCable"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/odn/cables/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get a cable */
        get: operations["getOdnCable"];
        put?: never;
        post?: never;
        /** Delete a cable (409 while still in use) */
        delete: operations["deleteOdnCable"];
        options?: never;
        head?: never;
        /** Change a cable */
        patch: operations["updateOdnCable"];
        trace?: never;
    };
    "/odn/fibers/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** Set a fibre's status or colour */
        patch: operations["updateOdnFiber"];
        trace?: never;
    };
    "/odn/fibers/{id}/trace": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Follow a fibre through splices to the ports it ends on
         * @description The path runs from the far end of the fibre's a-side to the far end of its b-side: panel ports, fibres and splices in order.
         *     An end is a panel port, an open fibre end (`open`), a cable with no node at that end (`unplaced`), or a loop.
         *     The loss estimate counts cable attenuation, recorded splice loss (0.1 dB when not recorded) and 0.5 dB per panel port.
         */
        get: operations["traceFiber"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/odn/tree": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** The documented PON tree of a PON port with ONU states, levels and per-splitter summaries */
        get: operations["getPonTree"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/odn/tree/splitters/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Attach or move under a PON port or splitter output port (ratio and free ports enforced) */
        put: operations["attachSplitter"];
        post?: never;
        /** Remove from the PON tree */
        delete: operations["detachSplitter"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/odn/tree/onus/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Attach or move under a PON port or splitter output port (ratio and free ports enforced) */
        put: operations["attachOnu"];
        post?: never;
        /** Remove from the PON tree */
        delete: operations["detachOnu"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/odn/mismatches": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** ONUs whose documented PON port differs from the one the OLT reports */
        get: operations["listOdnMismatches"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onus/{onu_id}/optical-path": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Documented path, estimated loss, class B+ margin, expected vs measured receive power */
        get: operations["getOpticalPath"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/reports": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Available reports */
        get: operations["listReports"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/sso/providers": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Providers shown as buttons on the sign-in page */
        get: operations["listSsoProviders"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/sso/discover": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** The provider for an email's domain (home-realm discovery) */
        post: operations["discoverSsoProvider"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/sso/{key}/start": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Start a sign-in at the provider (browser navigation)
         * @description Redirects to the provider's authorization endpoint with `state`, `nonce` and a PKCE S256 challenge,
         *     and sets a short `fc_sso` cookie that binds the sign-in to this browser. On failure it redirects to
         *     `/?sso_error=<code>` instead.
         */
        get: operations["startSso"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/sso/callback": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The provider's answer (the redirect URI to register at every provider)
         * @description Exchanges the code, verifies the ID token, finds, links or creates the user, sets roles from the provider's
         *     groups, and redirects: to `return_to` with the refresh-token cookie set; to `/#sso_mfa=<challenge_token>` when
         *     the second step is needed (complete it with `POST /auth/mfa/verify`); or to `/?sso_error=<code>`, with code one of
         *     `provider_unavailable`, `provider_error`, `access_denied`, `login_expired`, `invalid_token`, `email_missing`,
         *     `email_unverified`, `email_conflict`, `no_account`, `no_role`, `account_disabled`. Details are in the audit log
         *     (`auth.sso.login`).
         */
        get: operations["ssoCallback"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/identity-providers": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** The tenant's identity providers */
        get: operations["listIdentityProviders"];
        put?: never;
        /** Add an OpenID Connect provider */
        post: operations["createIdentityProvider"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/identity-providers/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        /** One identity provider */
        get: operations["getIdentityProvider"];
        put?: never;
        post?: never;
        /** Remove an identity provider; its users are unlinked and keep their accounts */
        delete: operations["deleteIdentityProvider"];
        options?: never;
        head?: never;
        /** Change an identity provider (`client_secret` null removes it; absent keeps it) */
        patch: operations["updateIdentityProvider"];
        trace?: never;
    };
    "/identity-providers/{id}/test": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Fetch the provider's discovery document and signing keys now */
        post: operations["testIdentityProvider"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/collectors": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Remote collectors with status and statistics
         * @description Each collector with its enrolled key's fingerprint (`key_fingerprint`, `enrolled_at`) and the last other key refused for its token (`key_rejected_at`, `key_rejected_fingerprint`, FC-P10-012).
         */
        get: operations["listCollectors"];
        put?: never;
        /** Register a collector; its token is returned once */
        post: operations["createCollector"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/collectors/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Revoke a collector */
        delete: operations["revokeCollector"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/collectors/{id}/rotate-token": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Issue a new collector token (the old one stops working) and forget the enrolled key
         * @description The next collector to start with the new token enrolls its own key (FC-P10-012). Use it when a token may have leaked or the collector moved to a new machine.
         */
        post: operations["rotateCollectorToken"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/collector/enroll": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A collector enrolls its keys (token, signed by the key being enrolled)
         * @description Called by a collector at every start (FC-P10-012). The first call pins `signing_key` (Ed25519) and
         *     `public_key` (X25519, device credentials are sealed to it); later calls with the same keys are
         *     answered the same way. Another key with the same token is refused (409, `reason: another_key`),
         *     recorded on the collector and audited. The request is signed by `signing_key` itself, which proves
         *     possession of its private key.
         */
        post: operations["collectorEnroll"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/collector/heartbeat": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Called by collectors (Authorization: Bearer fcc_… and FC-Signature) */
        post: operations["collectorHeartbeat"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/collector/calls/next": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Long poll: device calls queued for this collector (Authorization: Bearer fcc_… and FC-Signature)
         * @description Returns up to `max` queued calls as soon as there is one, or an empty list after `wait_ms`.
         *     Each call is one raw channel operation of a device session the core opened for an OLT reached
         *     through this collector (FC-P10-009): `open` (credentials sealed to the collector's key), `cli.ready`,
         *     `cli.run`, `snmp.get`, `snmp.walk`, `snmp.set` or `close`. Calls of one session must run in order.
         */
        post: operations["collectorNextCalls"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/collector/calls/results": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Results of device calls (up to 100 per request)
         * @description A result for a call that is not waiting for this collector (it timed out, or was never sent to it) is ignored; `accepted` counts the others.
         */
        post: operations["collectorCallResults"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/collector/traps": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Traps forwarded by a collector (up to 500 per request) */
        post: operations["collectorTraps"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/alarms/summary": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Count active alarms by severity */
        get: operations["getAlarmSummary"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/alarms/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        /** Get an alarm */
        get: operations["getAlarm"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/audit-entries": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List audit entries */
        get: operations["listAuditEntries"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/audit-entries/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export audit entries as CSV or JSON (up to the export limit) */
        get: operations["exportAuditEntries"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/audit-entries/verify": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Verify the audit hash chain */
        get: operations["verifyAuditChain"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/mfa/totp": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Start two-step sign-in set-up (TOTP secret and QR URI) */
        post: operations["enrolTotp"];
        /** Turn off two-step sign-in for yourself */
        delete: operations["disableTotp"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/mfa/totp/confirm": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Confirm two-step sign-in with a first code; returns recovery codes */
        post: operations["confirmTotp"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/password": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Change your password */
        post: operations["changePassword"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/sessions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List your active sessions */
        get: operations["listMySessions"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/sessions/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Sign out one of your sessions */
        delete: operations["revokeMySession"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auto-authorization-rules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List auto-authorization rules */
        get: operations["listAutoAuthorizationRules"];
        put?: never;
        /** Create an auto-authorization rule */
        post: operations["createAutoAuthorizationRule"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auto-authorization-rules/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete an auto-authorization rule */
        delete: operations["deleteAutoAuthorizationRule"];
        options?: never;
        head?: never;
        /** Change an auto-authorization rule */
        patch: operations["updateAutoAuthorizationRule"];
        trace?: never;
    };
    "/bandwidth-profiles/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** Change a bandwidth profile */
        patch: operations["updateBandwidthProfile"];
        trace?: never;
    };
    "/credential-sets": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List credential sets (secrets are never returned) */
        get: operations["listCredentialSets"];
        put?: never;
        /** Create a credential set */
        post: operations["createCredentialSet"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/credential-sets/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        /** Get a credential set (without secrets) */
        get: operations["getCredentialSet"];
        put?: never;
        post?: never;
        /** Delete an unused credential set */
        delete: operations["deleteCredentialSet"];
        options?: never;
        head?: never;
        /** Change a credential set; secrets are write-only */
        patch: operations["updateCredentialSet"];
        trace?: never;
    };
    "/device-commands": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List commands sent to devices */
        get: operations["listDeviceCommands"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/drivers": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List installed OLT drivers and the models they support */
        get: operations["listDrivers"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/maintenance-windows": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List maintenance windows */
        get: operations["listMaintenanceWindows"];
        put?: never;
        /** Create a maintenance window */
        post: operations["createMaintenanceWindow"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/maintenance-windows/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete a maintenance window */
        delete: operations["deleteMaintenanceWindow"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{id}/asset-history": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        /** List hardware changes on an OLT (boards, SFPs) */
        get: operations["listOltAssetHistory"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{id}/boards": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        /** List an OLT's boards */
        get: operations["listOltBoards"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{id}/discover": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Scan an OLT for unauthorized ONUs now */
        post: operations["discoverOnus"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{id}/pon-ports/latest": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        /** Latest ONU counts and signal summary per PON port */
        get: operations["listOltPonPortsLatest"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{id}/profiles": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        /** List line, service and traffic profiles read from the OLT */
        get: operations["listOltProfiles"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/olts/{id}/ssh-host-key": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Forget the OLT's pinned SSH host key (after a legitimate key change) */
        delete: operations["forgetOltSshHostKey"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onu-models": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List ONU models */
        get: operations["listOnuModels"];
        put?: never;
        /** Create an ONU model */
        post: operations["createOnuModel"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/onu-models/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        /** Get an ONU model */
        get: operations["getOnuModel"];
        put?: never;
        post?: never;
        /** Delete an unused ONU model */
        delete: operations["deleteOnuModel"];
        options?: never;
        head?: never;
        /** Change an ONU model */
        patch: operations["updateOnuModel"];
        trace?: never;
    };
    "/permissions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List every permission with its description */
        get: operations["listPermissions"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/regions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List regions */
        get: operations["listRegions"];
        put?: never;
        /** Create a region */
        post: operations["createRegion"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/regions/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete an empty region */
        delete: operations["deleteRegion"];
        options?: never;
        head?: never;
        /** Change a region */
        patch: operations["updateRegion"];
        trace?: never;
    };
    "/reports/alarms": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Report: alarms raised in a period */
        get: operations["reportAlarms"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/reports/olt-inventory": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Report: OLT inventory */
        get: operations["reportOltInventory"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/reports/onu-status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Report: ONU status */
        get: operations["reportOnuStatus"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/reports/pon-utilisation": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Report: PON port utilisation */
        get: operations["reportPonUtilisation"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/reports/signal": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Report: ONU optical signal */
        get: operations["reportSignal"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/reports/signal-histogram": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Report: ONU Rx distribution in 1 dB bins */
        get: operations["reportSignalHistogram"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/reports/signal-levels": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Report: ONUs per signal level */
        get: operations["reportSignalLevels"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/roles": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List roles */
        get: operations["listRoles"];
        put?: never;
        /** Create a role */
        post: operations["createRole"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/roles/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        /** Get a role */
        get: operations["getRole"];
        put?: never;
        post?: never;
        /** Delete an unassigned custom role */
        delete: operations["deleteRole"];
        options?: never;
        head?: never;
        /** Change a custom role */
        patch: operations["updateRole"];
        trace?: never;
    };
    "/setup": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Whether first-run set-up is still open */
        get: operations["getSetupStatus"];
        put?: never;
        /** Create the organisation and first administrator with the setup token */
        post: operations["completeSetup"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/thresholds": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List alarm thresholds */
        get: operations["listThresholds"];
        put?: never;
        /** Create an alarm threshold (network-wide or per OLT) */
        post: operations["createThreshold"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/thresholds/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete an alarm threshold */
        delete: operations["deleteThreshold"];
        options?: never;
        head?: never;
        /** Change an alarm threshold */
        patch: operations["updateThreshold"];
        trace?: never;
    };
    "/users": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List users */
        get: operations["listUsers"];
        put?: never;
        /** Create a user */
        post: operations["createUser"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/users/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        /** Get a user */
        get: operations["getUser"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** Change a user */
        patch: operations["updateUser"];
        trace?: never;
    };
    "/users/{id}/mfa": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Turn off a user's two-step sign-in */
        delete: operations["resetUserMfa"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/users/{id}/reset-password": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Set a temporary password for a user */
        post: operations["resetUserPassword"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/users/{id}/roles": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        /** Replace a user's role assignments */
        put: operations["setUserRoles"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/users/{id}/sessions": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Sign a user out everywhere */
        delete: operations["revokeUserSessions"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/vlans/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete an unused VLAN */
        delete: operations["deleteVlan"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export interface webhooks {
    event: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Event delivered to a registered endpoint
         * @description CloudEvents 1.0 structured JSON (`application/cloudevents+json`). Verify `FiberCore-Signature`
         *     before trusting the body. Respond `2xx` within 10 s. Anything else is retried with exponential
         *     back-off for up to 24 h. Deliveries are at-least-once, so deduplicate on `id`.
         */
        post: operations["receiveEvent"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export interface components {
    schemas: {
        AuditEntry: {
            /** Format: uuid */
            id: string;
            /** Format: date-time */
            occurred_at: string;
            actor: {
                type: string;
                /** Format: uuid */
                id: string;
                label: string;
            };
            action: string;
            outcome: string;
            target: {
                type: string;
                /** Format: uuid */
                id: string | null;
            };
            changes: {
                timezone: (string | null)[];
                display_name: string[];
            } | null;
            metadata: {
                code?: string;
                status?: number;
                /** Format: uuid */
                session_id?: string;
                reason?: string;
                /** Format: date-time */
                locked_until?: string;
                failed_count?: number;
                /** Format: uuid */
                admin_user_id?: string;
            } | null;
            ip: string;
            user_agent: string;
            request_id: string;
            seq: number | null;
            hash: string | null;
        };
        AutoAuthorizationRule: {
            /** Format: uuid */
            id: string;
            name: string;
            priority: number;
            enabled: boolean;
            match: {
                sn_prefixes: string[];
                pon_port_ids: string[];
            };
            action: {
                /** Format: uuid */
                template_id: string;
                description_pattern: string;
            };
            hit_count: number;
            /** Format: date-time */
            last_hit_at: string | null;
            /** Format: date-time */
            created_at: string;
            /** Format: date-time */
            updated_at: string;
            version: number;
        };
        CredentialSet: {
            /** Format: uuid */
            id: string;
            name: string;
            /** @enum {string} */
            kind: "ssh" | "telnet" | "snmp_v2c" | "snmp_v3" | "netconf" | "http_api";
            params: {
                username?: string;
            };
            /** Format: date-time */
            rotated_at: string | null;
            /** Format: date-time */
            created_at: string;
            /** Format: date-time */
            updated_at: string;
            version: number;
            secret_fields: string[];
            used_by_olts: number;
        };
        DeviceCommand: {
            /** Format: uuid */
            id: string;
            /** Format: date-time */
            occurred_at: string;
            /** Format: uuid */
            olt_id: string;
            /** Format: uuid */
            job_id: string | null;
            job_step_id: string | null;
            transport: string;
            operation: string;
            command: string;
            response: string;
            status: string;
            duration_ms: number;
            collector_id: string | null;
        };
        Driver: {
            id: string;
            vendor: string;
            version: string;
            sdk: string;
            transports: string[];
            /** @description JSON Schema for the OLT's `driver_settings` with this driver (e.g. ZTE `default_onu_type`); PATCH /olts/{id} checks settings against it. */
            settings_schema?: Record<string, never> | null;
            families: {
                key: string;
                display_name: string;
                technologies: string[];
                certification: string;
                capabilities: {
                    detect: {
                        support: string;
                    };
                    "inventory.read"?: {
                        support: string;
                    };
                    "onu.discover"?: {
                        support: string;
                    };
                    "onu.status.read"?: {
                        support: string;
                        note: string;
                    };
                    "onu.optical.read"?: {
                        support: string;
                        note: string;
                    };
                    "olt.health.read": {
                        support: string;
                        note: string;
                    };
                    "profiles.read"?: {
                        support: string;
                        note: string;
                    };
                    "onu.provision"?: {
                        support: string;
                        note: string;
                    };
                    "onu.delete"?: {
                        support: string;
                    };
                    "onu.enable"?: {
                        support: string;
                    };
                    "onu.disable"?: {
                        support: string;
                    };
                    "onu.reboot"?: {
                        support: string;
                    };
                    "onu.import"?: {
                        support: string;
                    };
                    "config.backup"?: {
                        support: string;
                        note: string;
                    };
                };
            }[];
        };
        MaintenanceWindow: {
            /** Format: uuid */
            id: string;
            name: string;
            /** @enum {string} */
            scope_type: "olt" | "pon_port" | "site";
            scope_ids: string[];
            /** Format: date-time */
            starts_at: string;
            /** Format: date-time */
            ends_at: string;
            suppress_notifications: boolean;
            suppress_webhooks: boolean;
            /** Format: uuid */
            created_by: string;
            /** Format: date-time */
            created_at: string;
        };
        OnuModel: {
            /** Format: uuid */
            id: string;
            vendor: string;
            model: string;
            equipment_id_patterns: string[];
            /** @enum {string} */
            device_type: "sfu" | "hgu" | "mdu" | "sbu" | "sfp_onu" | "other";
            technologies: string[];
            eth_ports: number;
            pots_ports: number;
            wifi_bands: string[];
            catv: boolean;
            usb_ports: number;
            capabilities: {
                ipv6?: boolean;
                tr069?: boolean;
                omci_wan?: boolean;
                wifi6?: boolean;
            };
            vendor_type_profiles: {
                zte?: {
                    onu_type: string;
                };
            };
            is_builtin: boolean;
            onu_count: number;
            /** Format: date-time */
            created_at: string;
            /** Format: date-time */
            updated_at: string;
            version: number;
        };
        Permission: {
            /** @example onu:read */
            key: string;
            description: string;
        };
        Region: {
            /** Format: uuid */
            id: string;
            code: string;
            name: string;
            /** Format: uuid */
            parent_id: string | null;
            /** Format: date-time */
            created_at: string;
            /** Format: date-time */
            updated_at: string;
            version: number;
        };
        Role: {
            /** Format: uuid */
            id: string;
            /** Format: uuid */
            tenant_id?: string;
            key: string;
            name: string;
            description: string | null;
            permissions: string[];
            is_builtin: boolean;
            /** Format: date-time */
            created_at: string;
            /** Format: date-time */
            updated_at: string;
            version: number;
        };
        Session: {
            /** Format: uuid */
            id: string;
            /** Format: date-time */
            created_at: string;
            /** Format: date-time */
            last_seen_at: string;
            ip: string | null;
            user_agent: string | null;
            mfa_verified: boolean;
            /** @description This is the session making the request. */
            current: boolean;
        };
        Threshold: {
            /** Format: uuid */
            id: string;
            /** @enum {string} */
            metric: "onu.rx_dbm" | "onu.rx_overload_dbm";
            /** @enum {string} */
            scope_type: "tenant" | "site" | "olt" | "pon_port" | "onu_model" | "onu";
            scope_id: string | null;
            /** @enum {string} */
            direction: "below" | "above";
            warning_value: number;
            critical_value: number;
            hysteresis: number;
            min_duration_s: number;
            enabled: boolean;
            /** Format: date-time */
            created_at: string;
            /** Format: date-time */
            updated_at: string;
            version: number;
        };
        IdentityProviderInput: {
            /** @description In the sign-in URL; unique across tenants. */
            key?: string;
            /** @description Shown on the sign-in button. */
            name?: string;
            /** @description https:// (http:// only for localhost). Its /.well-known/openid-configuration is used. */
            issuer?: string;
            client_id?: string;
            /** @description Stored sealed with the master key; never returned. Null for a public client (PKCE only). */
            client_secret?: string | null;
            /** @description Default openid, email, profile; openid is always sent. */
            scopes?: string[];
            /** @description Emails in these domains are sent here by home-realm discovery; a domain belongs to one provider. */
            email_domains?: string[];
            /** @default true */
            show_on_login: boolean;
            /**
             * @description Create a user at the first sign-in; needs a default role or group mappings.
             * @default false
             */
            auto_create: boolean;
            /**
             * Format: uuid
             * @description Role for created users when there are no group mappings.
             */
            default_role_id?: string | null;
            /**
             * @description Claim with the groups; a dotted path reaches nested claims (Keycloak: realm_access.roles).
             * @default groups
             */
            groups_claim: string;
            /** @description When not empty, the provider decides the roles at every sign-in: the user gets the roles of the groups they are in, and is refused when none match. Give role_id or role_key. */
            role_mappings?: {
                group: string;
                /** Format: uuid */
                role_id?: string;
                role_key?: string;
                /**
                 * @default tenant
                 * @enum {string}
                 */
                scope_type: "tenant" | "site" | "olt";
                /** Format: uuid */
                scope_id?: string;
            }[];
            /**
             * @description Link existing users by email even without email_verified (Microsoft Entra ID does not send it).
             * @default false
             */
            trust_email: boolean;
            /**
             * @description Linked users cannot sign in with a password while the provider is enabled.
             * @default false
             */
            enforce: boolean;
            /** @default true */
            enabled: boolean;
        };
        IdentityProvider: {
            /** Format: uuid */
            id: string;
            key: string;
            name: string;
            issuer: string;
            client_id: string;
            has_client_secret: boolean;
            scopes: string[];
            email_domains: string[];
            show_on_login: boolean;
            auto_create: boolean;
            /** Format: uuid */
            default_role_id: string | null;
            groups_claim: string;
            role_mappings: {
                group: string;
                /** Format: uuid */
                role_id: string;
                scope_type: string;
                /** Format: uuid */
                scope_id: string | null;
            }[];
            trust_email: boolean;
            enforce: boolean;
            enabled: boolean;
            linked_users: number;
            login_url: string;
            /** @description Register this at the provider. */
            redirect_uri: string | null;
            /** Format: date-time */
            created_at: string;
            /** Format: date-time */
            updated_at: string;
            version: number;
        };
        User: {
            /** Format: uuid */
            id: string;
            /** Format: email */
            email: string;
            display_name: string;
            /** @enum {string} */
            status: "active" | "disabled";
            locale: string | null;
            timezone: string | null;
            mfa_required: boolean;
            must_change_password: boolean;
            /** Format: date-time */
            last_login_at: string | null;
            /** Format: date-time */
            created_at: string;
            /** Format: date-time */
            updated_at: string;
            version: number;
            mfa_enabled: boolean;
            roles: {
                /** Format: uuid */
                role_id: string;
                role_key: string;
                role_name: string;
                scope_type: string;
                /** Format: uuid */
                scope_id: string | null;
            }[];
        };
        SavedViewInput: {
            name?: string;
            /** @description The page's URL search parameters (filters, sort). */
            query?: {
                [key: string]: string | number | boolean;
            };
            /** @description Visible columns in order; null means the page's default. */
            columns?: string[] | null;
            /** @description Visible read-only to everyone in the tenant. */
            shared?: boolean;
        };
        SavedView: components["schemas"]["SavedViewInput"] & {
            /** Format: uuid */
            id?: string;
            page?: string;
            mine?: boolean;
            owner_name?: string;
            /** Format: date-time */
            created_at?: string;
            /** Format: date-time */
            updated_at?: string;
            version?: number;
        };
        /**
         * Format: uuid
         * @description UUIDv7.
         * @example 01938a2e-7c4f-7b2a-9d1e-3f5a6b7c8d9e
         */
        Id: string;
        /** Format: date-time */
        Timestamp: string;
        GeoPoint: {
            lat: number;
            lng: number;
        };
        Tags: string[];
        /** @enum {string} */
        Severity: "critical" | "major" | "minor" | "warning" | "info";
        /** @description RFC 9457 Problem Details. */
        Problem: {
            /**
             * Format: uri
             * @example urn:fibercore:problem:validation_failed
             */
            type: string;
            title: string;
            status: number;
            detail?: string;
            instance?: string;
            /** @description Stable machine-readable code (see the error catalogue). */
            code: string;
            request_id?: string;
            /** @description Field-level errors for `validation_failed`. */
            errors?: {
                /** @description JSON Pointer to the field, for example `/services/0/vlan_id`. */
                path: string;
                code: string;
                message: string;
            }[];
            /** @description For device errors. Redacted excerpt of the device response. */
            device?: {
                olt_id?: components["schemas"]["Id"];
                step?: string;
                response_excerpt?: string;
            };
            job_id?: components["schemas"]["Id"];
        };
        /** @enum {string} */
        StockItemType: "onu" | "sfp" | "splitter" | "cable" | "connector" | "other";
        /** @enum {string} */
        StockStatus: "in_stock" | "issued" | "installed" | "rma" | "scrapped";
        /** @enum {string} */
        StockMovementType: "receive" | "transfer" | "issue" | "return" | "install" | "rma" | "scrap";
        /** @enum {string} */
        Connector: "sc_apc" | "sc_upc" | "lc_apc" | "lc_upc" | "fc_upc" | "other";
        Warehouse: {
            id: components["schemas"]["Id"];
            name: string;
            /** Format: uuid */
            site_id: string | null;
            site_name: string | null;
            /** @description Rows in the warehouse, serialised items among them, and total quantity. */
            stock: {
                items?: number;
                serialised?: number;
                quantity?: number;
            };
            /** Format: date-time */
            created_at: string;
        };
        TechnicianWrite: {
            name?: string;
            phone?: string | null;
            /**
             * Format: uuid
             * @description The user account of the technician, if any.
             */
            user_id?: string | null;
            active?: boolean;
            notes?: string | null;
        };
        Technician: {
            id: components["schemas"]["Id"];
            name: string;
            phone: string | null;
            /** Format: uuid */
            user_id: string | null;
            user_name: string | null;
            active: boolean;
            notes: string | null;
            /** @description Stock rows issued to the technician. */
            items_held: number;
            /** Format: date-time */
            created_at: string;
        };
        /** @description Serialised (one item, quantity 1) or a quantity of one SKU in one place. Where it is follows from status. */
        StockItem: {
            id: components["schemas"]["Id"];
            item_type: components["schemas"]["StockItemType"];
            sku: string;
            serial_number: string | null;
            quantity: number;
            status: components["schemas"]["StockStatus"];
            /** Format: uuid */
            onu_model_id?: string | null;
            onu_model?: string | null;
            /**
             * Format: uuid
             * @description Set when in_stock.
             */
            warehouse_id: string | null;
            warehouse_name?: string | null;
            /**
             * Format: uuid
             * @description Set when issued.
             */
            technician_id: string | null;
            technician_name?: string | null;
            /**
             * Format: uuid
             * @description The ONU or SFP module the item is installed on.
             */
            installed_ref: string | null;
            installed_on?: {
                /** @enum {string} */
                type?: "onu" | "sfp_module";
                id?: components["schemas"]["Id"];
                serial_number?: string;
                external_ref?: string | null;
                /** Format: uuid */
                olt_id?: string | null;
                port?: string | null;
            } | null;
            notes?: string | null;
            /** Format: date-time */
            created_at?: string;
            /** Format: date-time */
            updated_at?: string;
            version: number;
        };
        StockMovement: {
            id: components["schemas"]["Id"];
            type: components["schemas"]["StockMovementType"];
            stock_item_id: components["schemas"]["Id"];
            /**
             * Format: uuid
             * @description The quantity row that absorbed the moved quantity.
             */
            to_stock_item_id?: string | null;
            item_type?: components["schemas"]["StockItemType"];
            sku?: string;
            serial_number?: string | null;
            quantity: number;
            from_status?: components["schemas"]["StockStatus"] | null;
            to_status: components["schemas"]["StockStatus"];
            /** Format: uuid */
            from_warehouse_id?: string | null;
            from_warehouse_name?: string | null;
            /** Format: uuid */
            to_warehouse_id?: string | null;
            to_warehouse_name?: string | null;
            /** Format: uuid */
            from_technician_id?: string | null;
            from_technician_name?: string | null;
            /** Format: uuid */
            to_technician_id?: string | null;
            to_technician_name?: string | null;
            /** Format: uuid */
            installed_ref?: string | null;
            reference?: string | null;
            note?: string | null;
            /** @description Installed by serial when an ONU was provisioned or imported, or an OLT sync found an SFP. */
            automatic?: boolean;
            actor_type: string;
            /** Format: uuid */
            actor_id?: string | null;
            /** Format: date-time */
            occurred_at: string;
        };
        SfpModule: {
            id: components["schemas"]["Id"];
            vendor?: string | null;
            part_number?: string | null;
            serial_number: string | null;
            /**
             * @example GPON C+
             * @example XGS-PON N1
             */
            module_type?: string | null;
            wavelength_nm?: number | null;
            /** @description The last digital diagnostics snapshot. */
            ddm?: Record<string, never>;
            /** Format: date-time */
            installed_at: string;
            /** Format: date-time */
            removed_at: string | null;
            /** Format: uuid */
            olt_port_id: string | null;
            port_name?: string | null;
            /** Format: uuid */
            olt_id: string | null;
            olt_name?: string | null;
            /**
             * Format: uuid
             * @description The stock item linked by serial.
             */
            stock_item_id: string | null;
        };
        FiberRef: {
            id?: components["schemas"]["Id"];
            cable_id?: components["schemas"]["Id"];
            cable_code?: string;
            fiber_no?: number;
            tube_no?: number | null;
            color?: string | null;
            /** @enum {string} */
            status?: "free" | "used" | "reserved" | "damaged";
        };
        OdfPort: {
            id: components["schemas"]["Id"];
            node_id: components["schemas"]["Id"];
            panel: string;
            port_no: number;
            connector: components["schemas"]["Connector"] | null;
            /** @enum {string} */
            status: "free" | "used" | "reserved" | "damaged";
            label: string | null;
            /** Format: uuid */
            fiber_id: string | null;
            fiber?: components["schemas"]["FiberRef"] | null;
            /** Format: uuid */
            olt_port_id: string | null;
            olt_port?: {
                id?: components["schemas"]["Id"];
                name?: string;
                olt_id?: components["schemas"]["Id"];
                olt_name?: string;
            } | null;
        };
        SpliceWrite: {
            loss_db?: number | null;
            /** Format: date-time */
            spliced_at?: string | null;
            /** Format: uuid */
            technician_id?: string | null;
            notes?: string | null;
        };
        Splice: {
            id: components["schemas"]["Id"];
            node_id: components["schemas"]["Id"];
            node_code?: string;
            fiber_a_id: components["schemas"]["Id"];
            fiber_a?: components["schemas"]["FiberRef"];
            fiber_b_id: components["schemas"]["Id"];
            fiber_b?: components["schemas"]["FiberRef"];
            loss_db: number | null;
            /** Format: date-time */
            spliced_at: string | null;
            /** Format: uuid */
            technician_id: string | null;
            technician_name?: string | null;
            notes: string | null;
            /** Format: date-time */
            created_at?: string;
        };
        FiberTrace: {
            fiber: components["schemas"]["FiberRef"];
            path: {
                /** @enum {string} */
                kind: "odf_port" | "fiber" | "splice" | "end";
                /** Format: uuid */
                node_id?: string | null;
                node_code?: string | null;
                fiber?: components["schemas"]["FiberRef"];
                splice_id?: components["schemas"]["Id"];
                loss_db?: number | null;
                port?: components["schemas"]["OdfPort"];
                /** @enum {string} */
                reason?: "open" | "unplaced" | "loop" | "limit";
            }[];
            ends: ("odf_port" | "open" | "unplaced" | "loop" | "limit")[];
            splices: number;
            length_m: number;
            estimated_loss_db: number;
        };
        ListEnvelope: {
            data: unknown[];
            page: {
                next_cursor?: string | null;
                has_more: boolean;
                /** @description Present when cheap to compute. */
                total_estimate?: number | null;
            };
        };
        LoginRequest: {
            /** Format: email */
            email: string;
            password: string;
        };
        TokenResponse: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            status: "authenticated";
            access_token: string;
            /** @constant */
            token_type: "Bearer";
            /** @description Seconds. */
            expires_in: number;
            /** @description Omitted for browser clients (cookie instead). */
            refresh_token?: string;
        };
        MfaChallenge: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            status: "mfa_required";
            /** @description Short-lived (5 min), single use. */
            challenge_token: string;
            methods: ("totp" | "recovery_code" | "webauthn")[];
        };
        Principal: {
            /** @enum {string} */
            type: "user" | "api_key" | "oauth_client";
            id: components["schemas"]["Id"];
            tenant: {
                id: components["schemas"]["Id"];
                slug: string;
                name: string;
            };
            /** @description Effective permissions, each with its scope. */
            permissions: {
                permission: string;
                /** @enum {string} */
                scope_type: "tenant" | "site" | "olt";
                scope_ids?: components["schemas"]["Id"][];
            }[];
            restriction: string | null;
            display_name: string;
            email: string;
            mfa_enabled: boolean;
            locale?: string;
            timezone?: string;
        };
        ApiKey: {
            id: components["schemas"]["Id"];
            name: string;
            /** @example fc_live_8f3k2a */
            prefix: string;
            scopes: string[];
            allowed_cidrs: string[];
            /** Format: date-time */
            expires_at: string | null;
            /** Format: date-time */
            last_used_at: string | null;
            /** Format: uuid */
            created_by: string;
            created_at: components["schemas"]["Timestamp"];
            revoked_at: string | null;
        };
        ApiKeyCreate: {
            name: string;
            scopes: string[];
            allowed_cidrs?: string[];
            /** Format: date-time */
            expires_at?: string;
            /**
             * @default live
             * @enum {string}
             */
            environment: "live" | "test";
        };
        ApiKeyCreated: {
            id: components["schemas"]["Id"];
            name: string;
            /** @example fc_live_8f3k2a */
            prefix: string;
            scopes: string[];
            allowed_cidrs: string[];
            /** Format: date-time */
            expires_at: string | null;
            /** Format: date-time */
            last_used_at: string | null;
            /** Format: uuid */
            created_by: string;
            created_at: components["schemas"]["Timestamp"];
            /** @description Full key `fc_live_<prefix>_<secret>`. Shown once. */
            secret: string;
        };
        Site: {
            id: components["schemas"]["Id"];
            code: string;
            name: string;
            /** @enum {string} */
            kind: "central_office" | "pop" | "cabinet" | "building" | "datacenter" | "other";
            /** Format: uuid */
            region_id: string | null;
            address: string | null;
            lat: number | null;
            lng: number | null;
            tags: components["schemas"]["Tags"];
            olt_count: number;
            created_at: components["schemas"]["Timestamp"];
            updated_at: components["schemas"]["Timestamp"];
            version: number;
        };
        SiteWrite: {
            code: string;
            name: string;
            /** Format: uuid */
            region_id?: string | null;
            /** @enum {string} */
            kind?: "central_office" | "pop" | "cabinet" | "building" | "datacenter" | "other";
            address?: string | null;
            lat?: number | null;
            lng?: number | null;
            tags?: string[];
        };
        SitePatch: {
            code?: string;
            name?: string;
            /** Format: uuid */
            region_id?: string | null;
            /** @enum {string} */
            kind?: "central_office" | "pop" | "cabinet" | "building" | "datacenter" | "other";
            address?: string | null;
            lat?: number | null;
            lng?: number | null;
            tags?: string[];
        };
        /** @enum {string} */
        OltLifecycle: "planned" | "staging" | "active" | "maintenance" | "decommissioned";
        /** @enum {string} */
        Reachability: "unknown" | "reachable" | "degraded" | "unreachable";
        /** @enum {string} */
        Transport: "ssh" | "telnet" | "snmp" | "netconf" | "http";
        OltConnectionParams: {
            /** @description IP address or DNS name. */
            mgmt_host: string;
            transports?: ("ssh" | "telnet" | "snmp")[];
            ssh_port?: number;
            telnet_port?: number;
            snmp_port?: number;
            cli_credentials?: {
                /** @enum {string} */
                kind: "ssh" | "telnet" | "snmp_v2c" | "snmp_v3";
                params?: {
                    [key: string]: string;
                };
                secret?: {
                    [key: string]: string;
                };
            };
            snmp_credentials?: {
                /** @enum {string} */
                kind: "ssh" | "telnet" | "snmp_v2c" | "snmp_v3";
                params?: {
                    [key: string]: string;
                };
                secret?: {
                    [key: string]: string;
                };
            };
            cli_credential_set_id?: string;
            snmp_credential_set_id?: string;
            /** @description Pin a driver. Omit for auto-detection. */
            driver_id?: string;
            driver_settings?: Record<string, never>;
            /** @description Test through this remote collector instead of from the server (the OLT is on a network only the collector reaches). */
            collector_id?: string;
        };
        OltCreate: {
            name: string;
            /** Format: uuid */
            site_id?: string | null;
            vendor?: string | null;
            model?: string | null;
            driver_id?: string | null;
            /** @enum {string} */
            driver_mode?: "auto" | "pinned";
            mgmt_host: string;
            ssh_port?: number;
            telnet_port?: number;
            snmp_port?: number;
            netconf_port?: number;
            transports?: ("ssh" | "telnet" | "snmp" | "netconf" | "http")[];
            /** Format: uuid */
            cli_credential_id?: string | null;
            /** Format: uuid */
            snmp_credential_id?: string | null;
            /** Format: uuid */
            netconf_credential_id?: string | null;
            /**
             * Format: uuid
             * @description The remote collector that reaches this OLT; every poll, sync, backup and provisioning command then runs through it. Null to connect from the server.
             */
            collector_id?: string | null;
            /** @enum {string} */
            lifecycle?: "planned" | "staging" | "active" | "maintenance" | "decommissioned";
            driver_settings?: Record<string, never>;
            lat?: number | null;
            lng?: number | null;
            tags?: string[];
            notes?: string | null;
        };
        OltPatch: {
            name?: string;
            /** Format: uuid */
            site_id?: string | null;
            vendor?: string | null;
            model?: string | null;
            driver_id?: string | null;
            /** @enum {string} */
            driver_mode?: "auto" | "pinned";
            mgmt_host?: string;
            ssh_port?: number;
            telnet_port?: number;
            snmp_port?: number;
            netconf_port?: number;
            transports?: ("ssh" | "telnet" | "snmp" | "netconf" | "http")[];
            /** Format: uuid */
            cli_credential_id?: string | null;
            /** Format: uuid */
            snmp_credential_id?: string | null;
            /** Format: uuid */
            netconf_credential_id?: string | null;
            /**
             * Format: uuid
             * @description The remote collector that reaches this OLT; every poll, sync, backup and provisioning command then runs through it. Null to connect from the server.
             */
            collector_id?: string | null;
            /** @enum {string} */
            lifecycle?: "planned" | "staging" | "active" | "maintenance" | "decommissioned";
            /** @description Per-OLT tuning (max CLI sessions, poll intervals). Validated against the driver's settings schema. */
            driver_settings?: Record<string, never>;
            lat?: number | null;
            lng?: number | null;
            tags?: string[];
            notes?: string | null;
        };
        Olt: {
            id: components["schemas"]["Id"];
            name: string;
            /** Format: uuid */
            site_id: string | null;
            site: {
                /** Format: uuid */
                id: string;
                code: string;
                name: string;
            } | null;
            /** @example huawei */
            vendor: string | null;
            /** @example MA5800-X7 */
            model: string | null;
            firmware_version: string | null;
            hardware_version: string | null;
            serial_number: string | null;
            driver_id: string | null;
            driver_mode: string;
            driver_version: string | null;
            mgmt_host: string;
            ssh_port: number;
            telnet_port: number;
            snmp_port: number;
            netconf_port: number;
            transports: components["schemas"]["Transport"][];
            /** Format: uuid */
            cli_credential_id: string | null;
            /** Format: uuid */
            snmp_credential_id: string | null;
            netconf_credential_id: string | null;
            /** Format: uuid */
            collector_id: string | null;
            lifecycle: components["schemas"]["OltLifecycle"];
            reachability: components["schemas"]["Reachability"];
            /** Format: date-time */
            reachability_changed_at: string | null;
            ssh_host_key: string | null;
            /** Format: date-time */
            last_seen_at: string | null;
            /** Format: date-time */
            last_inventory_sync_at: string | null;
            /** Format: date-time */
            last_backup_at: string | null;
            pon_technologies: components["schemas"]["PonTechnology"][];
            driver_settings: Record<string, never>;
            lat: string | null;
            lng: string | null;
            tags: components["schemas"]["Tags"];
            notes: string | null;
            onu_count: number;
            pon_port_count: number;
            created_at: components["schemas"]["Timestamp"];
            updated_at: components["schemas"]["Timestamp"];
            version: number;
        };
        /** @enum {string} */
        PonTechnology: "gpon" | "xgpon" | "xgspon" | "combo_gpon_xgspon" | "epon" | "10gepon";
        OltPort: {
            id: components["schemas"]["Id"];
            /** @enum {string} */
            kind: "pon" | "uplink" | "mgmt";
            /** @enum {string} */
            technology: "gpon" | "xgpon" | "xgspon" | "combo_gpon_xgspon" | "epon" | "10gepon" | "ethernet";
            rack: number;
            shelf: number;
            slot: number;
            port: number;
            /** @example 0/1/3 */
            name: string;
            /** Format: uuid */
            board_id: string;
            if_index: string | null;
            /** @enum {string|null} */
            admin_state: "up" | "down" | null;
            /** @enum {string|null} */
            oper_state: "up" | "down" | "unknown" | null;
            speed_mbps: number | null;
            max_onus: number | null;
            description: string | null;
            attributes: Record<string, never>;
            /** Format: date-time */
            first_seen_at: string;
            /** Format: date-time */
            last_seen_at: string;
            removed_at: string | null;
            onu_count: number;
            onus_online: number;
            sfp: {
                vendor?: string;
                part_number?: string;
                serial_number?: string;
                module_type?: string;
                tx_dbm?: number | null;
                temperature_c?: number | null;
            } | null;
        };
        Capabilities: {
            /** Format: uuid */
            olt_id: string;
            driver_id: string;
            driver_version: string;
            detected: boolean;
            capabilities: {
                detect: {
                    support: string;
                };
                "onu.delete": {
                    support: string;
                };
                "onu.enable": {
                    support: string;
                };
                "onu.import": {
                    support: string;
                };
                "onu.reboot": {
                    support: string;
                };
                "onu.disable": {
                    support: string;
                };
                "onu.discover": {
                    support: string;
                };
                "config.backup": {
                    note: string;
                    support: string;
                };
                "onu.provision": {
                    note: string;
                    support: string;
                };
                "profiles.read": {
                    note: string;
                    support: string;
                };
                "inventory.read": {
                    support: string;
                };
                "olt.health.read": {
                    note: string;
                    support: string;
                };
                "onu.status.read": {
                    note: string;
                    support: string;
                };
                "onu.optical.read": {
                    note: string;
                    support: string;
                };
            };
        };
        /** @enum {string} */
        OnuOperState: "online" | "offline" | "los" | "dying_gasp" | "power_off" | "disabled" | "unauthorized" | "unknown";
        /** @enum {string} */
        OnuAdminState: "enabled" | "disabled" | "suspended";
        /** @enum {string} */
        SignalLevel: "ok" | "warning" | "critical" | "overload" | "unknown";
        Onu: {
            id: components["schemas"]["Id"];
            olt_id: components["schemas"]["Id"];
            olt_name: string;
            /** Format: uuid */
            site_id: string | null;
            pon_port_id: components["schemas"]["Id"];
            /** @example 0/1/3 */
            pon_port_name: string;
            /** @description ONU-ID / LLID on the PON port. */
            onu_index: number;
            serial_number: string | null;
            mac_address: string | null;
            loid: string | null;
            has_auth_secret: boolean;
            model: {
                /** Format: uuid */
                id: string;
                model: string;
                vendor: string;
                device_type: string;
            } | null;
            vendor_code: string | null;
            equipment_id: string | null;
            firmware_version: string | null;
            hardware_version: string | null;
            description: string | null;
            /** @description Business-system key (customer or subscription). */
            external_ref: string | null;
            address: string | null;
            lat: number | null;
            lng: number | null;
            admin_state: components["schemas"]["OnuAdminState"];
            oper_state: components["schemas"]["OnuOperState"];
            /** Format: date-time */
            oper_state_changed_at: string | null;
            /**
             * @example dying_gasp
             * @example los
             */
            last_down_cause: string | null;
            /** Format: date-time */
            last_online_at: string | null;
            /** Format: date-time */
            last_offline_at: string | null;
            /** @enum {string} */
            management_mode: "managed" | "imported_custom" | "unmanaged";
            /** @enum {string} */
            provisioning_status: "pending" | "provisioning" | "provisioned" | "failed" | "deprovisioning" | "drift";
            tags: components["schemas"]["Tags"];
            delegated: boolean;
            created_at: components["schemas"]["Timestamp"];
            updated_at: components["schemas"]["Timestamp"];
            version: number;
            /** @description Present with `include=latest` (last polled values). */
            latest: {
                /** Format: date-time */
                optical_ts?: string | null;
                onu_rx_dbm?: number | null;
                onu_tx_dbm?: number | null;
                olt_rx_dbm?: number | null;
                temperature_c?: number | null;
                signal_level?: components["schemas"]["SignalLevel"];
                in_bps?: number | null;
                out_bps?: number | null;
                distance_m?: number | null;
            } | null;
        };
        OnuPatch: {
            description?: string | null;
            external_ref?: string | null;
            address?: string | null;
            lat?: number | null;
            lng?: number | null;
            tags?: string[];
            /** Format: uuid */
            model_id?: string | null;
        };
        /** @description Per-ONU values for template parameters, for example `{"pppoe_username": "cust123", "internet_vlan": 120}`. Keys must be parameters the template declares. */
        ServiceOverrides: {
            [key: string]: string | number | boolean;
        };
        OnuProvisionRequest: {
            olt_id: string;
            pon_port_id: string;
            /** @description Omit to allocate the lowest free index. */
            onu_index?: number;
            serial_number: string;
            model_id?: string;
            service_template_id: string;
            service_template_version?: number;
            overrides?: Record<string, never>;
            description?: string;
            external_ref?: string;
            address?: string;
            location?: {
                lat: number;
                lng: number;
            };
            tags?: string[];
        };
        OnuDiagnostics: {
            onu_id: components["schemas"]["Id"];
            read_at: components["schemas"]["Timestamp"];
            cached?: boolean;
            oper_state: components["schemas"]["OnuOperState"];
            last_down_cause?: string | null;
            /** Format: date-time */
            last_down_at?: string | null;
            uptime_s?: number | null;
            distance_m?: number | null;
            optical?: {
                onu_rx_dbm?: number | null;
                onu_tx_dbm?: number | null;
                olt_rx_dbm?: number | null;
                temperature_c?: number | null;
                voltage_v?: number | null;
                bias_ma?: number | null;
                signal_level?: components["schemas"]["SignalLevel"];
            };
            uni_ports?: {
                index?: number;
                /** @enum {string} */
                type?: "eth" | "pots" | "catv" | "wifi";
                admin_state?: string;
                oper_state?: string;
                speed_mbps?: number | null;
            }[];
            firmware_version?: string | null;
        };
        UnauthorizedOnu: {
            id: components["schemas"]["Id"];
            olt_id: components["schemas"]["Id"];
            olt_name: string;
            pon_port_id: components["schemas"]["Id"];
            pon_port: string;
            serial_number: string | null;
            mac_address: string | null;
            loid: string | null;
            vendor_code: string | null;
            equipment_id: string | null;
            firmware_version: string;
            rx_dbm: number | null;
            /** @enum {string} */
            status: "pending" | "authorizing" | "ignored" | "gone";
            ignored_until: string | null;
            first_seen_at: components["schemas"]["Timestamp"];
            last_seen_at: components["schemas"]["Timestamp"];
            /** Format: uuid */
            last_job_id: string;
        };
        ExpectedOnuCreate: {
            serial_number: string;
            service_template_id: string;
            overrides?: Record<string, never>;
            description?: string;
            external_ref?: string;
            /** Format: date-time */
            expires_at?: string;
            scope?: {
                /** @enum {string} */
                type: "tenant" | "site" | "olt" | "pon_port";
                id?: string;
            };
        };
        ExpectedOnu: {
            id: components["schemas"]["Id"];
            serial_number: string;
            mac_address: string | null;
            loid: string | null;
            /** Format: uuid */
            template_id: string;
            external_ref: string;
            description: string;
            scope_type: string;
            /** Format: uuid */
            scope_id: string;
            overrides: Record<string, never>;
            /** @enum {string} */
            status: "waiting" | "matched" | "provisioned" | "failed" | "expired" | "cancelled";
            /** Format: uuid */
            matched_onu_id: string | null;
            /** Format: date-time */
            matched_at: string | null;
            /** Format: uuid */
            job_id: string | null;
            /** Format: date-time */
            expires_at: string;
            created_by_type: string;
            /** Format: uuid */
            created_by_id: string;
            created_at: components["schemas"]["Timestamp"];
            /** Format: date-time */
            updated_at: string;
            version: number;
        };
        /** @enum {string} */
        VlanPurpose: "internet" | "iptv" | "voip" | "management" | "tr069" | "walled_garden" | "transit" | "other";
        VlanWrite: {
            vlan_id: number;
            /** @description Q-in-Q S-VLAN. */
            outer_vlan_id?: number;
            name: string;
            purpose: components["schemas"]["VlanPurpose"];
            scope?: {
                /** @enum {string} */
                type: "site" | "olt";
                id: components["schemas"]["Id"];
            };
            description?: string;
        };
        Vlan: components["schemas"]["VlanWrite"] & {
            id: components["schemas"]["Id"];
            created_at: components["schemas"]["Timestamp"];
            version: number;
        };
        BandwidthProfileWrite: {
            name: string;
            /**
             * @default max
             * @enum {string}
             */
            up_dba_type: "fixed" | "assured" | "assured_max" | "max" | "fixed_assured_max";
            up_fixed_kbps?: number;
            up_assured_kbps?: number;
            up_max_kbps?: number;
            down_cir_kbps?: number;
            down_pir_kbps?: number;
            burst_kbytes?: number;
            priority?: number;
        };
        BandwidthProfile: {
            id: components["schemas"]["Id"];
            /** Format: uuid */
            tenant_id: string;
            name: string;
            /**
             * @default max
             * @enum {string}
             */
            up_dba_type: "fixed" | "assured" | "assured_max" | "max" | "fixed_assured_max";
            up_fixed_kbps: number;
            up_assured_kbps: number;
            up_max_kbps: number;
            down_cir_kbps: number;
            down_pir_kbps: number;
            burst_kbytes: number;
            priority: number;
            created_at: components["schemas"]["Timestamp"];
            /** Format: date-time */
            updated_at: string;
            version: number;
        };
        /**
         * @description Vendor-neutral service definition. Drivers turn it into vendor configuration (FR-PRV-014).
         *     Values can reference declared `parameters` as `{ { name } }`.
         */
        ServiceTemplateSpec: {
            /** @enum {string} */
            technology: "gpon" | "xgspon" | "epon" | "any";
            applies_to?: {
                device_types?: ("sfu" | "hgu" | "mdu" | "sbu" | "sfp_onu")[];
                model_ids?: components["schemas"]["Id"][];
            };
            /** @description Per-ONU inputs (supplied as `overrides`). */
            parameters?: {
                name: string;
                /** @enum {string} */
                type: "string" | "integer" | "boolean" | "vlan" | "secret";
                /** @default false */
                required?: boolean;
                default?: string | number | boolean;
            }[];
            services: {
                name: string;
                /** @enum {string} */
                kind: "internet" | "iptv" | "voip" | "management" | "tr069" | "other";
                /** @description VLAN ID or a parameter reference such as "{{internet_vlan}}". */
                vlan: number | string;
                /** @description VLAN on the UNI side (translation). 0 = untagged. */
                user_vlan?: number;
                bandwidth_profile_id?: components["schemas"]["Id"];
                /**
                 * @default access
                 * @enum {string}
                 */
                uni_mode: "access" | "trunk" | "translate" | "transparent" | "qinq";
                /** @description Empty = all Ethernet UNIs. */
                uni_ports?: number[];
                /** @default false */
                multicast: boolean;
            }[];
            /** @description Routed ONUs (HGU), configured over OMCI or ACS. */
            wan?: {
                /** @enum {string} */
                mode?: "bridge" | "pppoe" | "dhcp" | "static";
                /** @description Name of the service the WAN binds to. */
                service?: string;
                pppoe_username?: string;
                pppoe_password?: string;
                /** @default true */
                nat: boolean;
                /** @default false */
                ipv6: boolean;
            };
            acs_preset_id?: components["schemas"]["Id"];
        };
        ServiceTemplate: {
            id: components["schemas"]["Id"];
            key: string;
            name: string;
            description: string | null;
            /** @enum {string} */
            status: "draft" | "active" | "archived";
            created_at: components["schemas"]["Timestamp"];
            /** Format: date-time */
            updated_at: string;
            version: number;
            current_version: {
                version_no: number;
                spec: components["schemas"]["ServiceTemplateSpec"];
                notes?: string | null;
                created_at: components["schemas"]["Timestamp"];
            };
            /** @description ONUs using any version of this template. */
            onu_count: number;
        };
        /** @enum {string} */
        JobStatus: "queued" | "running" | "succeeded" | "succeeded_with_warnings" | "failed" | "rolled_back" | "cancelled";
        Job: {
            id: components["schemas"]["Id"];
            /** @example onu.provision */
            kind: string;
            status: components["schemas"]["JobStatus"];
            dry_run: boolean;
            target: {
                type?: string;
                id?: components["schemas"]["Id"];
            } | null;
            /** Format: uuid */
            olt_id: string | null;
            requested_by: {
                type: string;
                /** Format: uuid */
                id: string | null;
            };
            /** Format: uuid */
            parent_job_id: string | null;
            progress: number;
            children: {
                total?: number;
                done?: number;
                failed?: number;
            } | null;
            /** @description Ordered plan (always present for dry runs). */
            plan: components["schemas"]["JobStep"][] | null;
            /** @description Kind-specific result, for example `{ "onu_id": "…" }` for provisioning. */
            result: {
                [key: string]: unknown;
            } | null;
            error: components["schemas"]["Problem"] | null;
            warnings: string[];
            attempts: number;
            queued_at: components["schemas"]["Timestamp"];
            /** Format: date-time */
            started_at: string | null;
            /** Format: date-time */
            finished_at: string | null;
            /** @description Present with `include=steps`. */
            steps?: components["schemas"]["JobStep"][] | null;
        };
        JobStep: {
            seq: number;
            /** @example Create service port 1 (VLAN 100) */
            name: string;
            /** @enum {string} */
            kind: "device" | "verify" | "compensate" | "internal";
            /** @enum {string} */
            status: "pending" | "running" | "succeeded" | "failed" | "skipped" | "compensated";
            /** @description Rendered vendor commands (redacted) for CLI drivers. */
            commands?: string[];
            /** @description Commands that undo this step. */
            compensation?: string[];
            output_excerpt?: string | null;
            /** Format: date-time */
            started_at?: string | null;
            /** Format: date-time */
            finished_at?: string | null;
        };
        MetricSeriesSet: {
            /** @enum {string} */
            resolution: "raw" | "1h" | "1d";
            from: components["schemas"]["Timestamp"];
            to: components["schemas"]["Timestamp"];
            series: {
                /** @example onu_rx_dbm */
                metric: string;
                /**
                 * @example dBm
                 * @example bps
                 * @example %
                 * @example °C
                 */
                unit: string;
                /** @enum {string} */
                aggregation?: "raw" | "avg" | "min" | "max" | "last" | "p95";
                /** @description `[unix_ms, value]` pairs (compact for charting). */
                points: [
                    number,
                    number | null
                ][];
            }[];
            /** @description Effective thresholds for drawing reference lines. */
            thresholds?: {
                [key: string]: {
                    warning?: number | null;
                    critical?: number | null;
                };
            };
        };
        Alarm: {
            id: components["schemas"]["Id"];
            /** @example onu.los */
            type: string;
            severity: components["schemas"]["Severity"];
            /** @enum {string} */
            status: "active" | "acknowledged" | "cleared" | "closed";
            object: {
                /** @enum {string} */
                type: "onu" | "pon_port" | "olt" | "board" | "uplink" | "collector";
                /** Format: uuid */
                id?: string | null;
                name?: string;
            };
            /** Format: uuid */
            olt_id: string | null;
            /** Format: uuid */
            pon_port_id: string | null;
            /** Format: uuid */
            onu_id: string | null;
            summary: string;
            details: {
                [key: string]: unknown;
            };
            occurrence_count: number;
            first_seen_at: components["schemas"]["Timestamp"];
            last_seen_at: components["schemas"]["Timestamp"];
            /** Format: date-time */
            acknowledged_at: string | null;
            /** Format: uuid */
            acknowledged_by: string | null;
            /** Format: date-time */
            cleared_at: string | null;
            cleared_by_type: string | null;
            closed_at: string | null;
            /** Format: uuid */
            incident_id: string | null;
            suppressed: boolean;
            /** @enum {string|null} */
            suppressed_reason: "incident" | "maintenance" | "flapping" | "parent_down" | null;
            assignee_user_id: string | null;
            external_ticket_ref: string | null;
            version: number;
            transitions?: {
                from_status: string | null;
                to_status: string;
                actor_type: string;
                /** Format: uuid */
                actor_id: string | null;
                note: string | null;
                /** Format: date-time */
                occurred_at: string;
            }[];
        };
        /** @enum {string} */
        IncidentStatus: "open" | "acknowledged" | "resolved" | "closed";
        /** @enum {string} */
        IncidentKind: "fiber_fault" | "power_outage" | "pon_outage" | "olt_outage" | "uplink_outage" | "degradation" | "mass_outage" | "other";
        Incident: {
            id: components["schemas"]["Id"];
            /** @example INC-1042 */
            ref: string;
            kind: components["schemas"]["IncidentKind"];
            status: components["schemas"]["IncidentStatus"];
            severity: components["schemas"]["Severity"];
            /** @example Probable fibre fault upstream of splitter SP-17 */
            title: string;
            probable_cause: string | null;
            confidence: number | null;
            location: {
                /** @enum {string} */
                type?: "tree_node" | "pon_port" | "olt" | "site" | "area";
                id?: components["schemas"]["Id"];
                name?: string;
                point?: components["schemas"]["GeoPoint"];
            } | null;
            /** Format: uuid */
            olt_id: string | null;
            /** Format: uuid */
            pon_port_id: string | null;
            affected_onu_count: number;
            recovered_onu_count: number;
            descendant_onu_count: number;
            rule_key: string;
            in_maintenance: boolean;
            started_at: components["schemas"]["Timestamp"];
            /** Format: date-time */
            acknowledged_at: string | null;
            /** Format: uuid */
            acknowledged_by: string | null;
            /** Format: date-time */
            resolved_at: string | null;
            closed_at: string | null;
            assignee_user_id: string | null;
            external_ticket_ref: string | null;
            version: number;
        };
        ConfigSnapshot: {
            id: components["schemas"]["Id"];
            olt_id: components["schemas"]["Id"];
            captured_at: components["schemas"]["Timestamp"];
            /** @enum {string} */
            trigger: "scheduled" | "manual" | "pre_change" | "post_change" | "restore";
            changed: boolean;
            size_bytes: number;
            line_count: number;
            diff_summary: {
                added_lines?: number;
                removed_lines?: number;
            } | null;
            /** Format: uuid */
            job_id: string;
            /** Format: uuid */
            created_by: string;
        };
        WebhookEndpointWrite: {
            name: string;
            url: string;
            event_types: string[];
            filter?: {
                site_ids?: string[];
                olt_ids?: string[];
                tags?: string[];
            };
            timeout_ms?: number;
            allow_http?: boolean;
            allow_private_target?: boolean;
        };
        WebhookEndpointPatch: {
            name?: string;
            url?: string;
            event_types?: string[];
            filter?: {
                site_ids?: string[];
                olt_ids?: string[];
                tags?: string[];
            };
            timeout_ms?: number;
            allow_http?: boolean;
            allow_private_target?: boolean;
            /** @enum {string} */
            status?: "active" | "paused";
        };
        WebhookEndpoint: {
            id: components["schemas"]["Id"];
            name: string;
            url: string;
            event_types: string[];
            filter: {
                site_ids?: string[];
                olt_ids?: string[];
                tags?: string[];
            };
            /** @enum {string} */
            status: "active" | "paused" | "disabled_failing";
            allow_http: boolean;
            allow_private_target: boolean;
            timeout_ms: number;
            consecutive_failures: number;
            /** Format: date-time */
            last_success_at: string | null;
            /** Format: date-time */
            last_failure_at: string | null;
            disabled_at: string | null;
            /** Format: uuid */
            created_by: string;
            created_at: components["schemas"]["Timestamp"];
            /** Format: date-time */
            updated_at: string;
            version: number;
        };
        WebhookDelivery: {
            id: components["schemas"]["Id"];
            event_id: components["schemas"]["Id"];
            event_type: string;
            /** @enum {string} */
            status: "pending" | "retrying" | "succeeded" | "dead" | "suppressed";
            attempts: number;
            /** Format: date-time */
            next_attempt_at?: string | null;
            last_response_status?: number | null;
            last_latency_ms?: number | null;
            last_error?: string | null;
            created_at: components["schemas"]["Timestamp"];
            /** Format: date-time */
            completed_at?: string | null;
        };
        /** @description CloudEvents 1.0 envelope used for webhooks, WebSocket and SSE alike. */
        CloudEvent: {
            /** @constant */
            specversion: "1.0";
            id: components["schemas"]["Id"];
            /** @example /fibercore/<installation-id>/tenants/<tenant-id> */
            source: string;
            /** @example onu.offline */
            type: string;
            time: components["schemas"]["Timestamp"];
            /** @description Resource path, for example `onus/<id>`. */
            subject: string;
            tenantid: components["schemas"]["Id"];
            /** @description Per-subject monotonically increasing sequence (decimal string). */
            sequence: string;
            /** @constant */
            datacontenttype?: "application/json";
            dataschema?: string;
            /** @description Event-specific payload; schema per type in `/event-types`. */
            data: components["schemas"]["OnuStatusEventData"] | components["schemas"]["OnuSignalEventData"] | components["schemas"]["OnuLifecycleEventData"] | components["schemas"]["OltStatusEventData"] | components["schemas"]["AlarmEventData"] | components["schemas"]["IncidentEventData"] | components["schemas"]["ConfigurationChangedEventData"] | components["schemas"]["JobEventData"];
        };
        OnuRef: {
            id: components["schemas"]["Id"];
            serial_number?: string | null;
            external_ref?: string | null;
            olt_id: components["schemas"]["Id"];
            pon_port_id: components["schemas"]["Id"];
        };
        /** @description onu.online, onu.offline */
        OnuStatusEventData: {
            /** @constant */
            kind: "onu_status";
            onu: components["schemas"]["OnuRef"];
            oper_state: components["schemas"]["OnuOperState"];
            previous_state: components["schemas"]["OnuOperState"];
            /**
             * @example dying_gasp
             * @example los
             */
            cause?: string | null;
            /**
             * Format: uuid
             * @description Set when the event belongs to a correlated incident.
             */
            incident_id?: string | null;
        };
        /** @description onu.signal.warning, onu.signal.critical */
        OnuSignalEventData: {
            /** @constant */
            kind: "onu_signal";
            onu: components["schemas"]["OnuRef"];
            /** @enum {string} */
            metric: "onu_rx_dbm" | "olt_rx_dbm";
            value: number;
            threshold: number;
            level?: components["schemas"]["SignalLevel"];
        };
        /** @description onu.provisioned, onu.deleted, onu.rebooted, onu.suspended, onu.resumed, onu.discovered, onu.service.changed */
        OnuLifecycleEventData: {
            /** @constant */
            kind: "onu_lifecycle";
            onu: components["schemas"]["OnuRef"];
            /** Format: uuid */
            job_id?: string | null;
            /** Format: uuid */
            service_template_id?: string | null;
            actor?: {
                type?: string;
                id?: string | null;
            };
        };
        /** @description olt.online, olt.offline */
        OltStatusEventData: {
            /** @constant */
            kind: "olt_status";
            olt_id: components["schemas"]["Id"];
            name?: string;
            reachability: components["schemas"]["Reachability"];
            affected_onu_count?: number;
        };
        /** @description alarm.created, alarm.acknowledged, alarm.cleared */
        AlarmEventData: {
            /** @constant */
            kind: "alarm";
            alarm: components["schemas"]["Alarm"];
        };
        /** @description incident.created, incident.updated, incident.cleared */
        IncidentEventData: {
            /** @constant */
            kind: "incident";
            incident: components["schemas"]["Incident"];
            /** @description Up to 1000 refs inline. Fetch the full list from `/incidents/{id}/affected-onus`. */
            affected_external_refs?: string[];
            affected_external_refs_truncated?: boolean;
        };
        /** @description configuration.changed */
        ConfigurationChangedEventData: {
            /** @constant */
            kind: "configuration_changed";
            olt_id: components["schemas"]["Id"];
            snapshot_id: components["schemas"]["Id"];
            /** Format: uuid */
            previous_snapshot_id?: string | null;
            added_lines?: number;
            removed_lines?: number;
            /**
             * @description `external` = changed outside FiberCore (for example a direct CLI edit).
             * @enum {string}
             */
            origin?: "fibercore" | "external";
        };
        /** @description job.succeeded, job.failed */
        JobEventData: {
            /** @constant */
            kind: "job";
            job: components["schemas"]["Job"];
        };
        SearchResult: {
            /** @enum {string} */
            type: "onu" | "olt" | "site" | "splitter" | "odn_node";
            id: components["schemas"]["Id"];
            label: string;
            sublabel: string | null;
            status: string | null;
            tags: unknown[];
            score: number;
        };
    };
    responses: {
        /** @description Accepted. The operation runs asynchronously; follow `Location` or subscribe to `job.<id>`. */
        JobAccepted: {
            headers: {
                Location: components["headers"]["Location"];
                [name: string]: unknown;
            };
            content: {
                "application/json": components["schemas"]["Job"];
            };
        };
        /** @description Finished within `wait`, or a dry run (the job then has `dry_run=true` and a `plan`). */
        JobFinished: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/json": components["schemas"]["Job"];
            };
        };
        /** @description Malformed request or schema validation failure (`validation_failed`). */
        BadRequest: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description Missing, invalid or expired credentials. */
        Unauthorized: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description Authenticated but lacking the permission. Resources outside the caller's tenant or scope return 404 instead. */
        Forbidden: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description Not found, or not visible to the caller. */
        NotFound: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description State conflict (duplicate SN, ONU busy with another job, job already finished, …). */
        Conflict: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description `If-Match` does not match the current version. */
        PreconditionFailed: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description Semantically invalid (capability not supported, template incompatible with model, …). */
        Unprocessable: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description Rate limited. Retry after `Retry-After` seconds. */
        TooManyRequests: {
            headers: {
                "Retry-After"?: number;
                RateLimit: components["headers"]["RateLimit"];
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description The device didn't answer in time (`device_timeout`). */
        DeviceTimeout: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
    };
    parameters: {
        /**
         * @description Collector requests (FC-P10-012): `t=<unix ms>, s=<signature>`, an Ed25519 signature (base64url) by the
         *     collector's enrolled key over the lines `fibercore-collector-v1`, the collector ID, the endpoint after
         *     `/api/v1/collector/` (e.g. `calls/next`), `t`, and the hex SHA-256 of the exact body bytes. `t` must be
         *     within 5 minutes of the server's clock, and a signature is accepted once. Failures are 401 with a
         *     `reason`: `no_signature`, `not_enrolled`, `clock_skew` (with `server_time`), `bad_signature` or `replayed`.
         */
        CollectorSignature: string;
        /** @description Opaque cursor from `page.next_cursor`. */
        Cursor: string;
        Limit: number;
        /** @description Resources carrying all of these tags. */
        Tag: string[];
        /** @description ETag from a previous read. On mismatch the server returns 412. */
        IfMatch: string;
        /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
        Wait: number;
        /** @description Validate and return the plan (with rendered commands for CLI drivers) without touching the device or saving anything. */
        DryRun: boolean;
        From: string;
        To: string;
        /** @description `auto` picks raw / 1h / 1d from the time range and `max_points`. */
        Resolution: "auto" | "raw" | "1h" | "1d";
        MaxPoints: number;
        OltId: components["schemas"]["Id"];
        OnuId: components["schemas"]["Id"];
        JobId: components["schemas"]["Id"];
        WebhookId: components["schemas"]["Id"];
    };
    requestBodies: {
        ActionReason: {
            content: {
                "application/json": {
                    /** @description Stored in the audit log. */
                    reason?: string;
                };
            };
        };
        OptionalNote: {
            content: {
                "application/json": {
                    note?: string;
                };
            };
        };
    };
    headers: {
        /** @description URL of the created resource (or job). */
        Location: string;
        /** @description Weak entity tag derived from the resource version, for example `W/"7"`. */
        ETag: string;
        /** @description IETF RateLimit header: `limit=600, remaining=598, reset=42`. */
        RateLimit: string;
    };
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    login: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["LoginRequest"];
            };
        };
        responses: {
            /** @description Authenticated, or MFA required. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TokenResponse"] | components["schemas"]["MfaChallenge"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            429: components["responses"]["TooManyRequests"];
        };
    };
    verifyMfa: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    challenge_token: string;
                    code: string;
                };
            };
        };
        responses: {
            /** @description Authenticated. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TokenResponse"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            429: components["responses"]["TooManyRequests"];
        };
    };
    refreshToken: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    refresh_token?: string;
                };
            };
        };
        responses: {
            /** @description New token pair. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TokenResponse"];
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    logout: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Session revoked. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    getCurrentPrincipal: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Current principal. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Principal"];
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    updateOwnPreferences: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    display_name?: string;
                    locale?: string | null;
                    timezone?: string | null;
                };
            };
        };
        responses: {
            /** @description Saved. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
        };
    };
    listSavedViews: {
        parameters: {
            query: {
                page: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Views. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["SavedView"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
        };
    };
    createSavedView: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SavedViewInput"] & {
                    page: string;
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SavedView"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    deleteSavedView: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            404: components["responses"]["NotFound"];
        };
    };
    updateSavedView: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SavedViewInput"];
            };
        };
        responses: {
            /** @description Updated. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SavedView"];
                };
            };
            404: components["responses"]["NotFound"];
        };
    };
    getUiConfig: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Settings. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        map?: {
                            /** @description XYZ template from FC_MAP_TILE_URL, e.g. https://tile.example.net/{z}/{x}/{y}.png */
                            tile_url?: string | null;
                            attribution?: string | null;
                        };
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    listApiKeys: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                include_revoked?: boolean;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description API keys (secrets are never returned). */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["ApiKey"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createApiKey: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ApiKeyCreate"];
            };
        };
        responses: {
            /** @description Created. `secret` is only ever returned in this response. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ApiKeyCreated"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["Unprocessable"];
        };
    };
    revokeApiKey: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                api_key_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Revoked. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listSites: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                kind?: "central_office" | "pop" | "cabinet" | "building" | "datacenter" | "other";
                region_id?: string;
                /** @description Resources carrying all of these tags. */
                tag?: components["parameters"]["Tag"];
                q?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sites. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Site"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createSite: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SiteWrite"];
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Site"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
        };
    };
    getSite: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                site_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Site. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Site"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteSite: {
        parameters: {
            query?: never;
            header?: {
                /** @description ETag from a previous read. On mismatch the server returns 412. */
                "If-Match"?: components["parameters"]["IfMatch"];
            };
            path: {
                site_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            412: components["responses"]["PreconditionFailed"];
        };
    };
    updateSite: {
        parameters: {
            query?: never;
            header?: {
                /** @description ETag from a previous read. On mismatch the server returns 412. */
                "If-Match"?: components["parameters"]["IfMatch"];
            };
            path: {
                site_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/merge-patch+json": components["schemas"]["SitePatch"];
                "application/json": components["schemas"]["SitePatch"];
            };
        };
        responses: {
            /** @description Updated. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Site"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            412: components["responses"]["PreconditionFailed"];
        };
    };
    listOlts: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                site_id?: components["schemas"]["Id"];
                vendor?: string;
                lifecycle?: components["schemas"]["OltLifecycle"][];
                reachability?: components["schemas"]["Reachability"][];
                /** @description Resources carrying all of these tags. */
                tag?: components["parameters"]["Tag"];
                q?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OLTs. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Olt"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createOlt: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["OltCreate"];
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    ETag: components["headers"]["ETag"];
                    /** @description ID of the auto-discovery job */
                    "X-FiberCore-Job"?: components["schemas"]["Id"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Olt"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    testOltConnection: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["OltConnectionParams"];
            };
        };
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    getOlt: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OLT. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Olt"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteOlt: {
        parameters: {
            query?: never;
            header?: {
                /** @description ETag from a previous read. On mismatch the server returns 412. */
                "If-Match"?: components["parameters"]["IfMatch"];
            };
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Removed (soft delete; history is kept). */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            412: components["responses"]["PreconditionFailed"];
        };
    };
    updateOlt: {
        parameters: {
            query?: never;
            header?: {
                /** @description ETag from a previous read. On mismatch the server returns 412. */
                "If-Match"?: components["parameters"]["IfMatch"];
            };
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/merge-patch+json": components["schemas"]["OltPatch"];
                "application/json": components["schemas"]["OltPatch"];
            };
        };
        responses: {
            /** @description Updated. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Olt"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            412: components["responses"]["PreconditionFailed"];
            422: components["responses"]["Unprocessable"];
        };
    };
    syncOlt: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
            };
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /**
                     * @default [
                     *       "inventory",
                     *       "profiles",
                     *       "vlans"
                     *     ]
                     */
                    scope?: ("inventory" | "profiles" | "vlans" | "onus")[];
                    /**
                     * @description Brownfield import of ONUs already configured on the device (FR-PRV-012).
                     * @default false
                     */
                    import_onus?: boolean;
                };
            };
        };
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    listOltPorts: {
        parameters: {
            query?: {
                kind?: "pon" | "uplink" | "mgmt";
                include_removed?: boolean;
            };
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Ports. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["OltPort"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    getOltCapabilities: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Capabilities. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Capabilities"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    getOltMetrics: {
        parameters: {
            query?: {
                from?: components["parameters"]["From"];
                to?: components["parameters"]["To"];
                /** @description `auto` picks raw / 1h / 1d from the time range and `max_points`. */
                resolution?: components["parameters"]["Resolution"];
                max_points?: components["parameters"]["MaxPoints"];
            };
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Series. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MetricSeriesSet"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    listOltBackups: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                changed_only?: boolean;
            };
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Snapshots, newest first. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["ConfigSnapshot"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    backupOlt: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
            };
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["Unprocessable"];
        };
    };
    getOltBackupContent: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
                snapshot_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Configuration as plain text. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    diffOltBackups: {
        parameters: {
            query: {
                from: components["schemas"]["Id"];
                to: components["schemas"]["Id"];
            };
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Diff. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        from: components["schemas"]["Id"];
                        to: components["schemas"]["Id"];
                        added_lines: number;
                        removed_lines: number;
                        sections: string[];
                        unified_diff: string;
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    listOnus: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                olt_id?: components["schemas"]["Id"];
                pon_port_id?: components["schemas"]["Id"];
                site_id?: components["schemas"]["Id"];
                oper_state?: components["schemas"]["OnuOperState"][];
                admin_state?: components["schemas"]["OnuAdminState"][];
                signal_level?: components["schemas"]["SignalLevel"][];
                /** @description minLng,minLat,maxLng,maxLat: only ONUs with a location inside (the map, FC-P9-004). */
                bbox?: string;
                /** @description Exact match (case-insensitive). */
                serial_number?: string;
                mac_address?: string;
                /** @description Exact match. Main lookup key for business systems. */
                external_ref?: string;
                model_id?: components["schemas"]["Id"];
                provisioning_status?: ("pending" | "provisioning" | "provisioned" | "failed" | "deprovisioning" | "drift")[];
                /** @description Resources carrying all of these tags. */
                tag?: components["parameters"]["Tag"];
                loid?: string;
                q?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description ONUs. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Onu"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    provisionOnu: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
                /** @description Validate and return the plan (with rendered commands for CLI drivers) without touching the device or saving anything. */
                dry_run?: components["parameters"]["DryRun"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["OnuProvisionRequest"];
            };
        };
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
            429: components["responses"]["TooManyRequests"];
        };
    };
    getOnu: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description ONU. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Onu"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteOnu: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
                /** @description Validate and return the plan (with rendered commands for CLI drivers) without touching the device or saving anything. */
                dry_run?: components["parameters"]["DryRun"];
                force?: boolean;
            };
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    updateOnu: {
        parameters: {
            query?: never;
            header?: {
                /** @description ETag from a previous read. On mismatch the server returns 412. */
                "If-Match"?: components["parameters"]["IfMatch"];
            };
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/merge-patch+json": components["schemas"]["OnuPatch"];
                "application/json": components["schemas"]["OnuPatch"];
            };
        };
        responses: {
            /** @description Updated. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Onu"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            412: components["responses"]["PreconditionFailed"];
        };
    };
    enableOnu: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
            };
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: components["requestBodies"]["ActionReason"];
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    disableOnu: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
            };
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: components["requestBodies"]["ActionReason"];
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    suspendOnu: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
            };
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: components["requestBodies"]["ActionReason"];
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    resumeOnu: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
            };
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: components["requestBodies"]["ActionReason"];
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    rebootOnu: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
            };
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: components["requestBodies"]["ActionReason"];
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    factoryResetOnu: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: components["requestBodies"]["ActionReason"];
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    getOnuMetrics: {
        parameters: {
            query: {
                family: "optical" | "traffic";
                from?: components["parameters"]["From"];
                to?: components["parameters"]["To"];
                /** @description `auto` picks raw / 1h / 1d from the time range and `max_points`. */
                resolution?: components["parameters"]["Resolution"];
                max_points?: components["parameters"]["MaxPoints"];
            };
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Series. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MetricSeriesSet"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    readOnuOpticalNow: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
            };
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["Unprocessable"];
        };
    };
    getOnuStateHistory: {
        parameters: {
            query?: {
                from?: components["parameters"]["From"];
                to?: components["parameters"]["To"];
                limit?: components["parameters"]["Limit"];
            };
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Transitions, newest first. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: {
                            /** Format: date-time */
                            changed_at: string;
                            from_state?: components["schemas"]["OnuOperState"] | null;
                            to_state: components["schemas"]["OnuOperState"];
                            cause?: string | null;
                            /** @enum {string} */
                            source: "trap" | "poll" | "syslog" | "api" | "engine";
                        }[];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    listUnauthorizedOnus: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                olt_id?: components["schemas"]["Id"];
                status?: ("pending" | "authorizing" | "ignored" | "gone")[];
                pon_port_id?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Discovery feed, most recently seen first. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["UnauthorizedOnu"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    authorizeDiscoveredOnu: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
                /** @description Validate and return the plan (with rendered commands for CLI drivers) without touching the device or saving anything. */
                dry_run?: components["parameters"]["DryRun"];
            };
            header?: never;
            path: {
                unauthorized_onu_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    service_template_id: string;
                    service_template_version?: number;
                    model_id?: string;
                    onu_index?: number;
                    description?: string;
                    external_ref?: string;
                    address?: string;
                    overrides?: Record<string, never>;
                    location?: {
                        lat: number;
                        lng: number;
                    };
                };
            };
        };
        responses: {
            200: components["responses"]["JobFinished"];
            202: components["responses"]["JobAccepted"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    ignoreDiscoveredOnu: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                unauthorized_onu_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /** Format: date-time */
                    until?: string;
                };
            };
        };
        responses: {
            /** @description Ignored. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    listExpectedOnus: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                status?: ("waiting" | "matched" | "provisioned" | "failed" | "expired" | "cancelled")[];
                serial_number?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Expected ONUs. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["ExpectedOnu"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    createExpectedOnu: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ExpectedOnuCreate"];
            };
        };
        responses: {
            /** @description Registered. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ExpectedOnu"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    getExpectedOnu: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                expected_onu_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Expected ONU. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ExpectedOnu"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    cancelExpectedOnu: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                expected_onu_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Cancelled. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    listServiceTemplates: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                status?: "draft" | "active" | "archived";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Templates. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["ServiceTemplate"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    createServiceTemplate: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    key: string;
                    name: string;
                    description?: string;
                    /**
                     * @default active
                     * @enum {string}
                     */
                    status?: "draft" | "active";
                    spec: {
                        /** @enum {string} */
                        technology: "gpon" | "xgspon" | "epon" | "any";
                        applies_to?: {
                            device_types?: ("sfu" | "hgu" | "mdu" | "sbu" | "sfp_onu")[];
                            model_ids?: string[];
                        };
                        parameters?: {
                            name: string;
                            /** @enum {string} */
                            type: "string" | "integer" | "boolean" | "vlan" | "secret";
                            /** @default false */
                            required?: boolean;
                            default?: string | number | boolean;
                        }[];
                        services: {
                            name: string;
                            /** @enum {string} */
                            kind: "internet" | "iptv" | "voip" | "management" | "tr069" | "other";
                            vlan: number | string;
                            user_vlan?: number | string;
                            bandwidth_profile_id?: string;
                            /**
                             * @default access
                             * @enum {string}
                             */
                            uni_mode?: "access" | "trunk" | "translate" | "transparent" | "qinq";
                            uni_ports?: number[];
                            /** @default false */
                            multicast?: boolean;
                        }[];
                        wan?: {
                            /** @enum {string} */
                            mode?: "bridge" | "pppoe" | "dhcp" | "static";
                            service?: string;
                            pppoe_username?: string;
                            pppoe_password?: string;
                            nat?: boolean;
                            ipv6?: boolean;
                        };
                        acs_preset_id?: string;
                        olt_profiles?: {
                            line?: string;
                            service?: string;
                        };
                    };
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ServiceTemplate"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    getServiceTemplate: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                template_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Template. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ServiceTemplate"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    updateServiceTemplate: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                template_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name?: string;
                    description?: string | null;
                    /** @enum {string} */
                    status?: "draft" | "active" | "archived";
                    current_version_no?: number;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ServiceTemplate"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    createServiceTemplateVersion: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                template_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    spec: components["schemas"]["ServiceTemplateSpec"];
                    notes?: string;
                    /** @default true */
                    make_current?: boolean;
                };
            };
        };
        responses: {
            /** @description Version created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ServiceTemplate"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["Unprocessable"];
        };
    };
    listBandwidthProfiles: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Profiles. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["BandwidthProfile"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    createBandwidthProfile: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BandwidthProfileWrite"];
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BandwidthProfile"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    listVlans: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                purpose?: components["schemas"]["VlanPurpose"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description VLANs. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Vlan"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    createVlan: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["VlanWrite"];
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Vlan"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    listJobs: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                status?: components["schemas"]["JobStatus"][];
                kind?: string;
                olt_id?: components["schemas"]["Id"];
                target_id?: components["schemas"]["Id"];
                parent_job_id?: components["schemas"]["Id"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Jobs, newest first. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Job"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    getJob: {
        parameters: {
            query?: {
                /** @description Hold the response up to this many seconds for the job to finish. Returns 200 with the finished job, or 202 if it's still running. */
                wait?: components["parameters"]["Wait"];
                include?: "steps"[];
            };
            header?: never;
            path: {
                job_id: components["parameters"]["JobId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Job. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Job"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    cancelJob: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                job_id: components["parameters"]["JobId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Cancellation requested. */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Job"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    listAlarms: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                status?: ("active" | "acknowledged" | "cleared" | "closed")[];
                severity?: components["schemas"]["Severity"][];
                type?: string;
                olt_id?: components["schemas"]["Id"];
                onu_id?: components["schemas"]["Id"];
                incident_id?: components["schemas"]["Id"];
                include_suppressed?: boolean;
                from?: components["parameters"]["From"];
                to?: components["parameters"]["To"];
                pon_port_id?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Alarms. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Alarm"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    acknowledgeAlarm: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                alarm_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: components["requestBodies"]["OptionalNote"];
        responses: {
            /** @description Acknowledged. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Alarm"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    clearAlarm: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                alarm_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: components["requestBodies"]["OptionalNote"];
        responses: {
            /** @description Cleared. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Alarm"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    listIncidents: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                status?: components["schemas"]["IncidentStatus"][];
                kind?: components["schemas"]["IncidentKind"][];
                olt_id?: components["schemas"]["Id"];
                from?: components["parameters"]["From"];
                to?: components["parameters"]["To"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Incidents. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Incident"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    getIncident: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                incident_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Incident. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Incident"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    listIncidentAffectedOnus: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
            };
            header?: never;
            path: {
                incident_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Affected ONUs. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: {
                            onu_id: components["schemas"]["Id"];
                            external_ref: string | null;
                            serial_number: string | null;
                            description: string | null;
                            cause: string | null;
                            /** Format: date-time */
                            failed_at: string;
                            /** Format: date-time */
                            recovered_at: string | null;
                        }[];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    acknowledgeIncident: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                incident_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: components["requestBodies"]["OptionalNote"];
        responses: {
            /** @description Acknowledged. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Incident"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    listWebhooks: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Endpoints. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["WebhookEndpoint"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    createWebhook: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["WebhookEndpointWrite"];
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: components["schemas"]["Id"];
                        name: string;
                        url: string;
                        event_types: string[];
                        filter: {
                            site_ids?: string[];
                            olt_ids?: string[];
                            tags?: string[];
                        };
                        /** @enum {string} */
                        status: "active" | "paused" | "disabled_failing";
                        allow_http: boolean;
                        allow_private_target: boolean;
                        timeout_ms: number;
                        consecutive_failures: number;
                        /** Format: date-time */
                        last_success_at: string | null;
                        /** Format: date-time */
                        last_failure_at: string | null;
                        disabled_at: string | null;
                        /** Format: uuid */
                        created_by: string;
                        created_at: components["schemas"]["Timestamp"];
                        /** Format: date-time */
                        updated_at: string;
                        version: number;
                        /** @description Signing secret (`whsec_…`). Returned only here and on rotation. */
                        secret: string;
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            422: components["responses"]["Unprocessable"];
        };
    };
    getWebhook: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                webhook_id: components["parameters"]["WebhookId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Endpoint. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WebhookEndpoint"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteWebhook: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                webhook_id: components["parameters"]["WebhookId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    updateWebhook: {
        parameters: {
            query?: never;
            header?: {
                /** @description ETag from a previous read. On mismatch the server returns 412. */
                "If-Match"?: components["parameters"]["IfMatch"];
            };
            path: {
                webhook_id: components["parameters"]["WebhookId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/merge-patch+json": components["schemas"]["WebhookEndpointPatch"];
                "application/json": components["schemas"]["WebhookEndpointPatch"];
            };
        };
        responses: {
            /** @description Updated. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WebhookEndpoint"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            412: components["responses"]["PreconditionFailed"];
        };
    };
    rotateWebhookSecret: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                webhook_id: components["parameters"]["WebhookId"];
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /** @default 86400 */
                    overlap_seconds?: number;
                };
            };
        };
        responses: {
            /** @description New secret. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        secret: string;
                        /** Format: date-time */
                        previous_secret_expires_at: string;
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    testWebhook: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                webhook_id: components["parameters"]["WebhookId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Result of the test delivery. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WebhookDelivery"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    listWebhookDeliveries: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                status?: ("pending" | "retrying" | "succeeded" | "dead" | "suppressed")[];
                event_type?: string;
            };
            header?: never;
            path: {
                webhook_id: components["parameters"]["WebhookId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deliveries, newest first. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["WebhookDelivery"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    redeliverWebhook: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                webhook_id: components["parameters"]["WebhookId"];
                delivery_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Queued. */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WebhookDelivery"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    search: {
        parameters: {
            query: {
                q: string;
                types?: ("onu" | "olt" | "site" | "splitter" | "odn_node")[];
                limit?: number;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Results, best match first. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: components["schemas"]["SearchResult"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
        };
    };
    getOpenApiDocument: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OpenAPI 3.1 document. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            404: components["responses"]["NotFound"];
        };
    };
    listEventTypes: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Event types. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: {
                            /** @example onu.online */
                            type: string;
                            description: string;
                            /** @description JSON pointer into this OpenAPI document. */
                            data_schema: string;
                        }[];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    getOltBackup: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                olt_id: components["parameters"]["OltId"];
                snapshot_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Snapshot. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ConfigSnapshot"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    listWebhookAttempts: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                webhook_id: components["parameters"]["WebhookId"];
                delivery_id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    listWarehouses: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                q?: string;
                site_id?: components["schemas"]["Id"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Warehouses, by name. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Warehouse"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createWarehouse: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                    /** Format: uuid */
                    site_id?: string | null;
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Warehouse"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
        };
    };
    getWarehouse: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The warehouse. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Warehouse"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteWarehouse: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    updateWarehouse: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name?: string;
                    /** Format: uuid */
                    site_id?: string | null;
                };
            };
        };
        responses: {
            /** @description The warehouse. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Warehouse"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    listTechnicians: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                q?: string;
                active?: boolean;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Technicians, by name. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Technician"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createTechnician: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TechnicianWrite"] & unknown;
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Technician"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
        };
    };
    getTechnician: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The technician. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Technician"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteTechnician: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    updateTechnician: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TechnicianWrite"] & unknown;
            };
        };
        responses: {
            /** @description The technician. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Technician"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    listStockItems: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                /** @description Serial number or SKU fragment. */
                q?: string;
                item_type?: components["schemas"]["StockItemType"];
                status?: components["schemas"]["StockStatus"];
                warehouse_id?: components["schemas"]["Id"];
                technician_id?: components["schemas"]["Id"];
                /** @description The ONU or SFP module an item is installed on. */
                installed_ref?: components["schemas"]["Id"];
                serialised?: boolean;
                include_empty?: boolean;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Stock items. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["StockItem"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    getStockItem: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The item and up to 200 movements, newest first. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["StockItem"] & {
                        movements: components["schemas"]["StockMovement"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    updateStockItem: {
        parameters: {
            query?: never;
            header?: {
                /** @description ETag from a previous read. On mismatch the server returns 412. */
                "If-Match"?: components["parameters"]["IfMatch"];
            };
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    sku?: string;
                    /** Format: uuid */
                    onu_model_id?: string | null;
                    notes?: string | null;
                };
            };
        };
        responses: {
            /** @description The item. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["StockItem"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            412: components["responses"]["PreconditionFailed"];
        };
    };
    listStockMovements: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                type?: components["schemas"]["StockMovementType"];
                stock_item_id?: components["schemas"]["Id"];
                /** @description Movements into or out of this warehouse. */
                warehouse_id?: components["schemas"]["Id"];
                /** @description Movements to or from this technician. */
                technician_id?: components["schemas"]["Id"];
                since?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Movements. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["StockMovement"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createStockMovement: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    type: components["schemas"]["StockMovementType"];
                    stock_item_id?: components["schemas"]["Id"];
                    quantity?: number;
                    warehouse_id?: components["schemas"]["Id"];
                    technician_id?: components["schemas"]["Id"];
                    onu_id?: components["schemas"]["Id"];
                    items?: {
                        item_type: components["schemas"]["StockItemType"];
                        sku: string;
                        /** @description GPON serials in either form; stored as HWTC1A2B3C4D. */
                        serial_number?: string;
                        quantity?: number;
                        /** Format: uuid */
                        onu_model_id?: string | null;
                        notes?: string;
                    }[];
                    /** @description Delivery note, purchase order, RMA or ticket number. */
                    reference?: string;
                    note?: string;
                };
            };
        };
        responses: {
            /** @description The movements recorded. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: components["schemas"]["StockMovement"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    listSfpModules: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                /** @description Serial or part number fragment. */
                q?: string;
                olt_id?: components["schemas"]["Id"];
                /** @description Only modules still in their port. */
                current?: boolean;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description SFP modules, newest first. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["SfpModule"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    getSfpModule: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The module and its history (discovered, installed, replaced, removed). */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SfpModule"] & {
                        history: {
                            id?: components["schemas"]["Id"];
                            event?: string;
                            details?: Record<string, never>;
                            actor_type?: string;
                            /** Format: uuid */
                            actor_id?: string | null;
                            /** Format: date-time */
                            occurred_at?: string;
                        }[];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    listOdfPorts: {
        parameters: {
            query: {
                node_id: components["schemas"]["Id"];
                panel?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Ports by panel and number. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: components["schemas"]["OdfPort"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    createOdfPorts: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    node_id: components["schemas"]["Id"];
                    /** @default 1 */
                    panel?: string;
                    count: number;
                    /** @default 1 */
                    first_port_no?: number;
                    connector?: components["schemas"]["Connector"];
                };
            };
        };
        responses: {
            /** @description The ports created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: components["schemas"]["OdfPort"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    deleteOdfPort: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    updateOdfPort: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    label?: string | null;
                    connector?: components["schemas"]["Connector"] | null;
                    /** @enum {string} */
                    status?: "free" | "used" | "reserved" | "damaged";
                    /** Format: uuid */
                    fiber_id?: string | null;
                    /** Format: uuid */
                    olt_port_id?: string | null;
                };
            };
        };
        responses: {
            /** @description The port. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OdfPort"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    listSplices: {
        parameters: {
            query?: {
                node_id?: components["schemas"]["Id"];
                fiber_id?: components["schemas"]["Id"];
                cable_id?: components["schemas"]["Id"];
                limit?: number;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Splices. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: components["schemas"]["Splice"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
        };
    };
    createSplice: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description The closure (or other node) where both cables end. */
                    node_id: components["schemas"]["Id"];
                    fiber_a_id: components["schemas"]["Id"];
                    fiber_b_id: components["schemas"]["Id"];
                    loss_db?: number | null;
                    /** Format: date-time */
                    spliced_at?: string | null;
                    /** Format: uuid */
                    technician_id?: string | null;
                    notes?: string | null;
                };
            };
        };
        responses: {
            /** @description The splice. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Splice"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    deleteSplice: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    updateSplice: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SpliceWrite"] & unknown;
            };
        };
        responses: {
            /** @description The splice. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Splice"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listOdnNodes: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                q?: string;
                kind?: string;
                site_id?: string;
                bbox?: string;
                /** @description Resources carrying all of these tags. */
                tag?: components["parameters"]["Tag"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description List envelope: { data, page }. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    createOdnNode: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {string} */
                    kind: "closure" | "cabinet" | "odf" | "fdt" | "fat" | "pole" | "handhole" | "manhole" | "building" | "other";
                    code: string;
                    name?: string | null;
                    site_id?: string | null;
                    address?: string | null;
                    tags?: string[];
                    custom?: Record<string, never>;
                    lat?: number | null;
                    lng?: number | null;
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    getOdnNode: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteOdnNode: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    updateOdnNode: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {string} */
                    kind?: "closure" | "cabinet" | "odf" | "fdt" | "fat" | "pole" | "handhole" | "manhole" | "building" | "other";
                    code?: string;
                    name?: string | null;
                    site_id?: string | null;
                    address?: string | null;
                    tags?: string[];
                    custom?: Record<string, never>;
                    lat?: number | null;
                    lng?: number | null;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    listOdnSplitters: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                q?: string;
                node_id?: string;
                ratio_out?: number;
                unattached?: boolean;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description List envelope: { data, page }. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    createOdnSplitter: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    code: string;
                    node_id?: string | null;
                    /** @enum {integer} */
                    ratio_out: 2 | 4 | 8 | 16 | 32 | 64 | 128;
                    /** @enum {string} */
                    splitter_type?: "plc" | "fbt";
                    level?: number | null;
                    insertion_loss_db?: number | null;
                    tags?: string[];
                    custom?: Record<string, never>;
                    lat?: number | null;
                    lng?: number | null;
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    getOdnSplitter: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteOdnSplitter: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    updateOdnSplitter: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    code?: string;
                    node_id?: string | null;
                    /** @enum {string} */
                    splitter_type?: "plc" | "fbt";
                    level?: number | null;
                    insertion_loss_db?: number | null;
                    tags?: string[];
                    custom?: Record<string, never>;
                    lat?: number | null;
                    lng?: number | null;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    listOdnCables: {
        parameters: {
            query?: {
                /** @description Opaque cursor from `page.next_cursor`. */
                cursor?: components["parameters"]["Cursor"];
                limit?: components["parameters"]["Limit"];
                q?: string;
                node_id?: string;
                cable_role?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description List envelope: { data, page }. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    createOdnCable: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    code: string;
                    /** @enum {string} */
                    cable_role: "feeder" | "distribution" | "drop" | "patch";
                    /** @enum {string} */
                    fiber_type?: "g652d" | "g657a1" | "g657a2" | "g655" | "other";
                    fiber_count: number;
                    tube_count?: number | null;
                    length_m?: number | null;
                    attenuation_db_per_km?: number;
                    a_node_id?: string | null;
                    b_node_id?: string | null;
                    /** @enum {string|null} */
                    install_method?: "aerial" | "duct" | "buried" | "indoor" | "other" | null;
                    color_scheme?: string | null;
                    route_geojson?: {
                        /** @constant */
                        type: "LineString";
                        coordinates: number[][];
                    } | null;
                    tags?: string[];
                    custom?: Record<string, never>;
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    getOdnCable: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteOdnCable: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    updateOdnCable: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    code?: string;
                    /** @enum {string} */
                    cable_role?: "feeder" | "distribution" | "drop" | "patch";
                    /** @enum {string} */
                    fiber_type?: "g652d" | "g657a1" | "g657a2" | "g655" | "other";
                    length_m?: number | null;
                    attenuation_db_per_km?: number;
                    a_node_id?: string | null;
                    b_node_id?: string | null;
                    /** @enum {string|null} */
                    install_method?: "aerial" | "duct" | "buried" | "indoor" | "other" | null;
                    color_scheme?: string | null;
                    route_geojson?: {
                        /** @constant */
                        type: "LineString";
                        coordinates: number[][];
                    } | null;
                    tags?: string[];
                    custom?: Record<string, never>;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    updateOdnFiber: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {string} */
                    status?: "free" | "used" | "reserved" | "damaged";
                    color?: string;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    traceFiber: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The trace. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["FiberTrace"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    getPonTree: {
        parameters: {
            query: {
                pon_port_id: components["schemas"]["Id"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    attachSplitter: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    parent: {
                        /** @enum {string} */
                        type: "pon_port" | "splitter";
                        id: components["schemas"]["Id"];
                    };
                    parent_port_no?: number | null;
                };
            };
        };
        responses: {
            /** @description Attached. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    detachSplitter: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Detached. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    attachOnu: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    parent: {
                        /** @enum {string} */
                        type: "pon_port" | "splitter";
                        id: components["schemas"]["Id"];
                    };
                    parent_port_no?: number | null;
                };
            };
        };
        responses: {
            /** @description Attached. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    detachOnu: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Detached. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    listOdnMismatches: {
        parameters: {
            query?: {
                limit?: components["parameters"]["Limit"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    getOpticalPath: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                onu_id: components["parameters"]["OnuId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    listReports: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    listSsoProviders: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: {
                            key: string;
                            name: string;
                            login_url: string;
                        }[];
                    };
                };
            };
        };
    };
    discoverSsoProvider: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    email: string;
                };
            };
        };
        responses: {
            /** @description The provider to use; `login_url` carries the email as `login_hint`. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        key: string;
                        name: string;
                        login_url: string;
                    };
                };
            };
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
        };
    };
    startSso: {
        parameters: {
            query?: {
                /** @description A path in FiberCore to open after sign-in (anything else is ignored). */
                return_to?: string;
                login_hint?: string;
            };
            header?: never;
            path: {
                key: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description To the provider, or back to the sign-in page with `sso_error`. */
            302: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            429: components["responses"]["TooManyRequests"];
        };
    };
    ssoCallback: {
        parameters: {
            query?: {
                code?: string;
                state?: string;
                error?: string;
                error_description?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Signed in, second step, or an error code for the sign-in page. */
            302: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            429: components["responses"]["TooManyRequests"];
        };
    };
    listIdentityProviders: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. `redirect_uri` is null until FC_PUBLIC_URL is set. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: components["schemas"]["IdentityProvider"][];
                        redirect_uri: string | null;
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createIdentityProvider: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": WithRequired<components["schemas"]["IdentityProviderInput"], "key" | "name" | "issuer" | "client_id">;
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IdentityProvider"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["Unprocessable"];
        };
    };
    getIdentityProvider: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IdentityProvider"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteIdentityProvider: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Removed. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    updateIdentityProvider: {
        parameters: {
            query?: never;
            header?: {
                "If-Match"?: string;
            };
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["IdentityProviderInput"];
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IdentityProvider"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            412: components["responses"]["PreconditionFailed"];
            422: components["responses"]["Unprocessable"];
        };
    };
    testIdentityProvider: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description `ok` with the endpoints and the number of usable signing keys, or `ok: false` with the error. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        ok: boolean;
                        error?: string;
                        issuer?: string;
                        authorization_endpoint?: string;
                        token_endpoint?: string;
                        userinfo_endpoint?: string | null;
                        signing_keys?: number;
                        redirect_uri: string | null;
                        warning?: string;
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    listCollectors: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    createCollector: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                    site_id?: string | null;
                };
            };
        };
        responses: {
            /** @description Created, with token (fcc_…). */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    revokeCollector: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Revoked. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    rotateCollectorToken: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["schemas"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    collectorEnroll: {
        parameters: {
            query?: never;
            header: {
                /**
                 * @description Collector requests (FC-P10-012): `t=<unix ms>, s=<signature>`, an Ed25519 signature (base64url) by the
                 *     collector's enrolled key over the lines `fibercore-collector-v1`, the collector ID, the endpoint after
                 *     `/api/v1/collector/` (e.g. `calls/next`), `t`, and the hex SHA-256 of the exact body bytes. `t` must be
                 *     within 5 minutes of the server's clock, and a signature is accepted once. Failures are 401 with a
                 *     `reason`: `no_signature`, `not_enrolled`, `clock_skew` (with `server_time`), `bad_signature` or `replayed`.
                 */
                "FC-Signature": components["parameters"]["CollectorSignature"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description Ed25519 public key, base64 SPKI DER. */
                    signing_key: string;
                    /** @description X25519 public key, base64 SPKI DER. */
                    public_key: string;
                    version?: string;
                    hostname?: string;
                    /** @description As in the heartbeat; set with the keys on the first enrollment. */
                    capabilities?: Record<string, never>;
                };
            };
        };
        responses: {
            /** @description Enrolled (now or before). */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        enrolled: boolean;
                        /** @description SHA256: and the base64 digest of signing_key. */
                        fingerprint: string;
                        /** Format: date-time */
                        server_time: string;
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    collectorHeartbeat: {
        parameters: {
            query?: never;
            header: {
                /**
                 * @description Collector requests (FC-P10-012): `t=<unix ms>, s=<signature>`, an Ed25519 signature (base64url) by the
                 *     collector's enrolled key over the lines `fibercore-collector-v1`, the collector ID, the endpoint after
                 *     `/api/v1/collector/` (e.g. `calls/next`), `t`, and the hex SHA-256 of the exact body bytes. `t` must be
                 *     within 5 minutes of the server's clock, and a signature is accepted once. Failures are 401 with a
                 *     `reason`: `no_signature`, `not_enrolled`, `clock_skew` (with `server_time`), `bad_signature` or `replayed`.
                 */
                "FC-Signature": components["parameters"]["CollectorSignature"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version?: string;
                    hostname?: string;
                    stats?: Record<string, never>;
                    /** @description What the collector does, e.g. { "traps": true, "polling": true }. Only a collector reporting polling gets OLTs to poll. */
                    capabilities?: Record<string, never>;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    collectorNextCalls: {
        parameters: {
            query?: never;
            header: {
                /**
                 * @description Collector requests (FC-P10-012): `t=<unix ms>, s=<signature>`, an Ed25519 signature (base64url) by the
                 *     collector's enrolled key over the lines `fibercore-collector-v1`, the collector ID, the endpoint after
                 *     `/api/v1/collector/` (e.g. `calls/next`), `t`, and the hex SHA-256 of the exact body bytes. `t` must be
                 *     within 5 minutes of the server's clock, and a signature is accepted once. Failures are 401 with a
                 *     `reason`: `no_signature`, `not_enrolled`, `clock_skew` (with `server_time`), `bad_signature` or `replayed`.
                 */
                "FC-Signature": components["parameters"]["CollectorSignature"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /** @default 20 */
                    max?: number;
                    /** @default 20000 */
                    wait_ms?: number;
                };
            };
        };
        responses: {
            /** @description Calls to run, oldest first. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        calls: {
                            id: string;
                            /** Format: uuid */
                            session: string;
                            /** @enum {string} */
                            op: "open" | "cli.ready" | "cli.run" | "snmp.get" | "snmp.walk" | "snmp.set" | "close";
                            args: Record<string, never>;
                        }[];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    collectorCallResults: {
        parameters: {
            query?: never;
            header: {
                /**
                 * @description Collector requests (FC-P10-012): `t=<unix ms>, s=<signature>`, an Ed25519 signature (base64url) by the
                 *     collector's enrolled key over the lines `fibercore-collector-v1`, the collector ID, the endpoint after
                 *     `/api/v1/collector/` (e.g. `calls/next`), `t`, and the hex SHA-256 of the exact body bytes. `t` must be
                 *     within 5 minutes of the server's clock, and a signature is accepted once. Failures are 401 with a
                 *     `reason`: `no_signature`, `not_enrolled`, `clock_skew` (with `server_time`), `bad_signature` or `replayed`.
                 */
                "FC-Signature": components["parameters"]["CollectorSignature"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    results: {
                        id: string;
                        ok: boolean;
                        /** @description The operation's result when ok. */
                        result?: unknown;
                        error?: {
                            /** @description A driver error code. */
                            code: string;
                            message: string;
                            detail?: Record<string, never>;
                        };
                    }[];
                };
            };
        };
        responses: {
            /** @description { accepted } */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        accepted: number;
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    collectorTraps: {
        parameters: {
            query?: never;
            header: {
                /**
                 * @description Collector requests (FC-P10-012): `t=<unix ms>, s=<signature>`, an Ed25519 signature (base64url) by the
                 *     collector's enrolled key over the lines `fibercore-collector-v1`, the collector ID, the endpoint after
                 *     `/api/v1/collector/` (e.g. `calls/next`), `t`, and the hex SHA-256 of the exact body bytes. `t` must be
                 *     within 5 minutes of the server's clock, and a signature is accepted once. Failures are 401 with a
                 *     `reason`: `no_signature`, `not_enrolled`, `clock_skew` (with `server_time`), `bad_signature` or `replayed`.
                 */
                "FC-Signature": components["parameters"]["CollectorSignature"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    traps: Record<string, never>[];
                };
            };
        };
        responses: {
            /** @description { accepted } */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
        };
    };
    getAlarmSummary: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        active: {
                            critical: number;
                            major: number;
                            minor: number;
                            warning: number;
                            info: number;
                        };
                        open_incidents: number;
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    getAlarm: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Alarm"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listAuditEntries: {
        parameters: {
            query?: {
                actor_id?: string;
                actor_type?: "user" | "api_key" | "oauth_client" | "collector" | "system";
                action?: string;
                outcome?: "success" | "failure" | "denied";
                target_type?: string;
                target_id?: string;
                request_id?: string;
                from?: string;
                to?: string;
                limit?: number;
                cursor?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["AuditEntry"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    exportAuditEntries: {
        parameters: {
            query: {
                actor_id?: string;
                actor_type?: "user" | "api_key" | "oauth_client" | "collector" | "system";
                action?: string;
                outcome?: "success" | "failure" | "denied";
                target_type?: string;
                target_id?: string;
                request_id?: string;
                from?: string;
                to?: string;
                format: "csv" | "json";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    verifyAuditChain: {
        parameters: {
            query?: {
                from_seq?: number;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        ok: boolean;
                        checked: number;
                        first_seq: number;
                        last_seq: number;
                        bad_seq: number | null;
                        reason: string | null;
                        unsealed: number;
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    enrolTotp: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        secret: string;
                        otpauth_uri: string;
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    disableTotp: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    password: string;
                };
            };
        };
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    confirmTotp: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    code: string;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        recovery_codes: string[];
                        note: string;
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    changePassword: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    current_password: string;
                    new_password: string;
                };
            };
        };
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    listMySessions: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Session"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    revokeMySession: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listAutoAuthorizationRules: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["AutoAuthorizationRule"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createAutoAuthorizationRule: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                    priority?: number;
                    enabled?: boolean;
                    match: {
                        olt_ids?: string[];
                        pon_port_ids?: string[];
                        sn_prefixes?: string[];
                        models?: string[];
                    };
                    action: {
                        template_id: string;
                        description_pattern?: string;
                    };
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AutoAuthorizationRule"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    deleteAutoAuthorizationRule: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    updateAutoAuthorizationRule: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name?: string;
                    priority?: number;
                    enabled?: boolean;
                    match?: {
                        olt_ids?: string[];
                        pon_port_ids?: string[];
                        sn_prefixes?: string[];
                        models?: string[];
                    };
                    action?: {
                        template_id: string;
                        description_pattern?: string;
                    };
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AutoAuthorizationRule"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    updateBandwidthProfile: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name?: string;
                    /** @enum {string} */
                    up_dba_type?: "fixed" | "assured" | "assured_max" | "max" | "fixed_assured_max";
                    up_fixed_kbps?: number;
                    up_assured_kbps?: number;
                    up_max_kbps?: number;
                    down_cir_kbps?: number;
                    down_pir_kbps?: number;
                    burst_kbytes?: number;
                    priority?: number;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BandwidthProfile"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listCredentialSets: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["CredentialSet"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createCredentialSet: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                    /** @enum {string} */
                    kind: "ssh" | "telnet" | "snmp_v2c" | "snmp_v3" | "netconf" | "http_api";
                    params?: Record<string, never>;
                    secret: Record<string, never>;
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CredentialSet"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    getCredentialSet: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CredentialSet"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteCredentialSet: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    updateCredentialSet: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name?: string;
                    /** @enum {string} */
                    kind?: "ssh" | "telnet" | "snmp_v2c" | "snmp_v3" | "netconf" | "http_api";
                    params?: Record<string, never>;
                    secret?: Record<string, never>;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CredentialSet"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listDeviceCommands: {
        parameters: {
            query?: {
                olt_id?: string;
                job_id?: string;
                status?: "ok" | "error" | "timeout";
                from?: string;
                to?: string;
                limit?: number;
                cursor?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["DeviceCommand"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    listDrivers: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Driver"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    listMaintenanceWindows: {
        parameters: {
            query?: {
                active?: boolean;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["MaintenanceWindow"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createMaintenanceWindow: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                    /** @enum {string} */
                    scope_type: "olt" | "pon_port" | "site";
                    scope_ids: string[];
                    /** Format: date-time */
                    starts_at: string;
                    /** Format: date-time */
                    ends_at: string;
                    suppress_notifications?: boolean;
                    suppress_webhooks?: boolean;
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MaintenanceWindow"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    deleteMaintenanceWindow: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listOltAssetHistory: {
        parameters: {
            query?: {
                limit?: number;
            };
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: {
                            /** Format: uuid */
                            id: string;
                            asset_type: string;
                            /** Format: uuid */
                            asset_id: string;
                            event: string;
                            details: {
                                port?: string;
                                /** Format: uuid */
                                olt_id: string;
                                part_number?: string | null;
                                serial_number: string;
                                position?: string;
                                board_type?: string;
                            };
                            actor_type: string;
                            actor_id: string | null;
                            /** Format: date-time */
                            occurred_at: string;
                        }[];
                        page: {
                            has_more: boolean;
                            next_cursor: string | null;
                        };
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listOltBoards: {
        parameters: {
            query?: {
                include_removed?: boolean;
            };
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: {
                            /** Format: uuid */
                            id: string;
                            rack: number;
                            shelf: number;
                            slot: number;
                            kind: string;
                            board_type: string;
                            status: string;
                            vendor_status: string | null;
                            serial_number: string;
                            hardware_version: string | null;
                            software_version: string | null;
                            attributes: Record<string, never>;
                            /** Format: date-time */
                            first_seen_at: string;
                            /** Format: date-time */
                            last_seen_at: string;
                            /** Format: date-time */
                            removed_at: string | null;
                        }[];
                        page: {
                            has_more: boolean;
                            next_cursor: string | null;
                        };
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    discoverOnus: {
        parameters: {
            query?: {
                wait?: number;
            };
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** Format: uuid */
                        id: string;
                        kind: string;
                        status: string;
                        dry_run: boolean;
                        target: {
                            type: string;
                            /** Format: uuid */
                            id: string;
                        };
                        /** Format: uuid */
                        olt_id: string;
                        requested_by: {
                            type: string;
                            /** Format: uuid */
                            id: string;
                        };
                        parent_job_id: string | null;
                        progress: number;
                        children: string | null;
                        plan: string | null;
                        result: {
                            new: number;
                            gone: number;
                            seen: number;
                            known: number;
                            warnings: unknown[];
                            auto_provisioned: {
                                via: string;
                                /** Format: uuid */
                                job_id: string;
                                serial: string;
                            }[];
                        };
                        error: string | null;
                        warnings: unknown[];
                        attempts: number;
                        /** Format: date-time */
                        queued_at: string;
                        /** Format: date-time */
                        started_at: string;
                        /** Format: date-time */
                        finished_at: string;
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listOltPonPortsLatest: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: {
                            /** Format: uuid */
                            pon_port_id: string;
                            name: string;
                            /** Format: date-time */
                            ts: string | null;
                            onu_total: number | null;
                            onu_online: number | null;
                            onus_bad_signal: number;
                            avg_onu_rx_dbm: string | null;
                        }[];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listOltProfiles: {
        parameters: {
            query?: {
                kind?: string;
            };
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        data: {
                            /** Format: uuid */
                            id: string;
                            kind: string;
                            vendor_ref: string;
                            name: string;
                            attributes: Record<string, never>;
                            managed: boolean;
                            /** Format: date-time */
                            synced_at: string;
                        }[];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    forgetOltSshHostKey: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listOnuModels: {
        parameters: {
            query?: {
                vendor?: string;
                device_type?: "sfu" | "hgu" | "mdu" | "sbu" | "sfp_onu" | "other";
                equipment_id?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["OnuModel"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createOnuModel: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    vendor: string;
                    model: string;
                    equipment_id_patterns?: string[];
                    /** @enum {string} */
                    device_type: "sfu" | "hgu" | "mdu" | "sbu" | "sfp_onu" | "other";
                    technologies?: ("gpon" | "xgpon" | "xgspon" | "epon" | "10gepon")[];
                    eth_ports?: number;
                    pots_ports?: number;
                    usb_ports?: number;
                    wifi_bands?: ("2.4" | "5" | "6")[];
                    catv?: boolean;
                    capabilities?: Record<string, never>;
                    vendor_type_profiles?: {
                        [key: string]: {
                            [key: string]: string;
                        };
                    };
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OnuModel"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    getOnuModel: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OnuModel"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteOnuModel: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    updateOnuModel: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    vendor?: string;
                    model?: string;
                    equipment_id_patterns?: string[];
                    /** @enum {string} */
                    device_type?: "sfu" | "hgu" | "mdu" | "sbu" | "sfp_onu" | "other";
                    technologies?: ("gpon" | "xgpon" | "xgspon" | "epon" | "10gepon")[];
                    eth_ports?: number;
                    pots_ports?: number;
                    usb_ports?: number;
                    wifi_bands?: ("2.4" | "5" | "6")[];
                    catv?: boolean;
                    capabilities?: Record<string, never>;
                    vendor_type_profiles?: {
                        [key: string]: {
                            [key: string]: string;
                        };
                    };
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OnuModel"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    listPermissions: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Permission"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    listRegions: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Region"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createRegion: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    code: string;
                    name: string;
                    /** Format: uuid */
                    parent_id?: string | null;
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Region"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    deleteRegion: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    updateRegion: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    code?: string;
                    name?: string;
                    /** Format: uuid */
                    parent_id?: string | null;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Region"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    reportAlarms: {
        parameters: {
            query?: {
                from?: string;
                to?: string;
                olt_id?: string;
                format?: "json" | "csv";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        report: string;
                        title: string;
                        /** Format: date-time */
                        generated_at: string;
                        columns: string[];
                        data: {
                            type: string;
                            severity: string;
                            raised: number;
                            still_open: number;
                            cleared: number;
                            mean_minutes_to_clear: number | null;
                            max_minutes_to_clear: number | null;
                            acknowledged: number;
                        }[];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    reportOltInventory: {
        parameters: {
            query?: {
                format?: "json" | "csv";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/csv": string;
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    reportOnuStatus: {
        parameters: {
            query?: {
                group_by?: "olt" | "pon_port" | "site";
                olt_id?: string;
                format?: "json" | "csv";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        report: string;
                        title: string;
                        /** Format: date-time */
                        generated_at: string;
                        columns: string[];
                        data: {
                            /** Format: uuid */
                            group_id: string;
                            group_name: string;
                            olt_name: string;
                            total: number;
                            online: number;
                            down: number;
                            los: number;
                            dying_gasp: number;
                            offline: number;
                            disabled: number;
                            unknown: number;
                            online_pct: number;
                        }[];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    reportPonUtilisation: {
        parameters: {
            query?: {
                olt_id?: string;
                min_pct?: number;
                format?: "json" | "csv";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        report: string;
                        title: string;
                        /** Format: date-time */
                        generated_at: string;
                        columns: string[];
                        data: {
                            olt_name: string;
                            /** Format: uuid */
                            pon_port_id: string;
                            pon_port: string;
                            technology: string;
                            onus: number;
                            max_onus: number;
                            utilisation_pct: number;
                            online: number;
                            oper_state: string;
                        }[];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    reportSignal: {
        parameters: {
            query?: {
                level?: string;
                olt_id?: string;
                limit?: number;
                format?: "json" | "csv";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        report: string;
                        title: string;
                        /** Format: date-time */
                        generated_at: string;
                        columns: string[];
                        data: {
                            /** Format: uuid */
                            onu_id: string;
                            serial_number: string;
                            external_ref: string | null;
                            olt_name: string;
                            pon_port: string;
                            onu_index: number;
                            oper_state: string;
                            signal_level: string;
                            onu_rx_dbm: string | null;
                            olt_rx_dbm: string | null;
                            onu_tx_dbm: string | null;
                            temperature_c: string | null;
                            distance_m: string | null;
                            measured_at: string | null;
                        }[];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    reportSignalHistogram: {
        parameters: {
            query?: {
                olt_id?: string;
                format?: "json" | "csv";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        report: string;
                        title: string;
                        /** Format: date-time */
                        generated_at: string;
                        columns: string[];
                        data: unknown[];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    reportSignalLevels: {
        parameters: {
            query?: {
                olt_id?: string;
                format?: "json" | "csv";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        report: string;
                        title: string;
                        /** Format: date-time */
                        generated_at: string;
                        columns: string[];
                        data: {
                            signal_level: string;
                            onus: number;
                        }[];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    listRoles: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Role"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createRole: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    key: string;
                    name: string;
                    description?: string | null;
                    permissions: string[];
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Role"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    getRole: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Role"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteRole: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    updateRole: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    key?: string;
                    name?: string;
                    description?: string | null;
                    permissions?: string[];
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Role"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    getSetupStatus: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        needs_setup: boolean;
                    };
                };
            };
        };
    };
    completeSetup: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    setup_token: string;
                    tenant: {
                        slug: string;
                        name: string;
                    };
                    admin: {
                        /** Format: email */
                        email: string;
                        display_name: string;
                        password: string;
                    };
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        status: string;
                        access_token: string;
                        token_type: string;
                        expires_in: number;
                        refresh_token: string;
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            409: components["responses"]["Conflict"];
        };
    };
    listThresholds: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["Threshold"][];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createThreshold: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {string} */
                    metric: "onu.rx_dbm" | "onu.rx_overload_dbm";
                    /** @enum {string} */
                    scope_type?: "tenant" | "site" | "olt" | "pon_port" | "onu_model" | "onu";
                    scope_id?: string | null;
                    /** @enum {string} */
                    direction?: "below" | "above";
                    warning_value?: number | null;
                    critical_value?: number | null;
                    hysteresis?: number;
                    enabled?: boolean;
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Threshold"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
        };
    };
    deleteThreshold: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    updateThreshold: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    warning_value?: number | null;
                    critical_value?: number | null;
                    hysteresis?: number;
                    enabled?: boolean;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Threshold"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    listUsers: {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
                status?: "invited" | "active" | "locked" | "disabled";
                email?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ListEnvelope"] & {
                        data?: components["schemas"]["User"][];
                    };
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    createUser: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** Format: email */
                    email: string;
                    display_name: string;
                    password: string;
                    /** @default true */
                    must_change_password?: boolean;
                    /** @default false */
                    mfa_required?: boolean;
                    locale?: string;
                    timezone?: string;
                    roles?: {
                        /** Format: uuid */
                        role_id?: string;
                        role_key?: string;
                        /**
                         * @default tenant
                         * @enum {string}
                         */
                        scope_type?: "tenant" | "site" | "olt";
                        /** Format: uuid */
                        scope_id?: string;
                    }[];
                };
            };
        };
        responses: {
            /** @description Created. */
            201: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    Location: components["headers"]["Location"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["User"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["Unprocessable"];
        };
    };
    getUser: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["User"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    updateUser: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    display_name?: string;
                    /** @enum {string} */
                    status?: "active" | "disabled";
                    locale?: string | null;
                    timezone?: string | null;
                    mfa_required?: boolean;
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["User"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            412: components["responses"]["PreconditionFailed"];
            422: components["responses"]["Unprocessable"];
        };
    };
    resetUserMfa: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    resetUserPassword: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    password: string;
                };
            };
        };
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    setUserRoles: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    roles: {
                        /** Format: uuid */
                        role_id?: string;
                        role_key?: string;
                        /**
                         * @default tenant
                         * @enum {string}
                         */
                        scope_type?: "tenant" | "site" | "olt";
                        /** Format: uuid */
                        scope_id?: string;
                    }[];
                };
            };
        };
        responses: {
            /** @description OK. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
        };
    };
    revokeUserSessions: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    deleteVlan: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Done; no content. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    receiveEvent: {
        parameters: {
            query?: never;
            header: {
                /** @description `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">[,v1=<second secret during rotation>]` */
                "FiberCore-Signature": string;
                "FiberCore-Event-Id": components["schemas"]["Id"];
                "FiberCore-Delivery-Attempt": number;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/cloudevents+json": components["schemas"]["CloudEvent"];
            };
        };
        responses: {
            /** @description Accepted by receiver (any 2xx). */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
}
type WithRequired<T, K extends keyof T> = T & {
    [P in K]-?: T[P];
};
