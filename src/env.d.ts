declare namespace Cloudflare {
  interface Env {
    PROJECTS: DurableObjectNamespace<import('./project').Project>
    REGISTRY: DurableObjectNamespace<import('./project').Registry>
    INGEST_LIMIT: RateLimit
    SIGNIN_LIMIT: RateLimit
    OAUTH_KV: KVNamespace
    /** Where data is stored: 'eu', 'us', 'fedramp', or empty for no restriction. */
    JURISDICTION: DurableObjectJurisdiction | ''
    ADMIN_TOKEN: string
    /** Key of the project on this server that records how the server itself is used. Off when missing. */
    STATS_KEY?: string
  }
  interface GlobalProps {
    mainModule: typeof import('./worker')
  }
}
interface Env extends Cloudflare.Env {}
