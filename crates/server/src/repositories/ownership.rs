//! Organization ownership checks for rows addressed by id in a URL.

use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use sqlx::PgPool;
use uuid::Uuid;

/// Tables whose rows belong to one organization through an `org_id` column.
#[derive(Debug, Clone, Copy)]
pub enum Owned {
    Monitor,
    MonitorGroup,
    MonitorTag,
    StatusPage,
    MaintenanceWindow,
    Channel,
    Incident,
    InboundIntegration,
    ApiToken,
}

impl Owned {
    fn table(self) -> &'static str {
        match self {
            Self::Monitor => "monitors",
            Self::MonitorGroup => "monitor_groups",
            Self::MonitorTag => "monitor_tags",
            Self::StatusPage => "status_pages",
            Self::MaintenanceWindow => "maintenance_windows",
            Self::Channel => "notification_channels",
            Self::Incident => "incidents",
            Self::InboundIntegration => "inbound_integrations",
            Self::ApiToken => "api_tokens",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Monitor => "monitor",
            Self::MonitorGroup => "group",
            Self::MonitorTag => "tag",
            Self::StatusPage => "status page",
            Self::MaintenanceWindow => "maintenance window",
            Self::Channel => "notification channel",
            Self::Incident => "incident",
            Self::InboundIntegration => "integration",
            Self::ApiToken => "API token",
        }
    }
}

/// Returns the organization that owns row `id` after checking that the caller holds at least
/// `min_role` there. A missing row and a row in an organization the caller does not belong to
/// both give the same 404, so ids from other organizations cannot be probed for existence.
pub async fn require_owned(
    pool: &PgPool,
    auth: &AuthContext,
    kind: Owned,
    id: Uuid,
    min_role: OrgRole,
) -> ApiResult<String> {
    // The table name comes from the fixed list above, never from input.
    let sql = format!("SELECT org_id FROM {} WHERE id = $1", kind.table());
    let org_id: Option<String> = sqlx::query_scalar(&sql)
        .bind(id)
        .fetch_optional(pool)
        .await?;
    let Some(org_id) = org_id else {
        return Err(ApiError::NotFound(format!("{} not found", kind.label())));
    };
    if !auth.is_server_admin() && auth.org_role(&org_id).is_none() {
        return Err(ApiError::NotFound(format!("{} not found", kind.label())));
    }
    auth.require_org_role(&org_id, min_role)?;
    Ok(org_id)
}
