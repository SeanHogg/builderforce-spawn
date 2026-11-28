//! A signed-in session: the `bfk_` key, exchanged for a short-lived workspace token
//! (`/api/auth/tenant-api-key-token`) and re-scoped to the chosen workspace
//! (`/api/auth/workspace-token`) — the platform's client rules. The token is reused
//! until a minute before it expires; a 401 re-exchanges once; a refused key is
//! [`CloudError::KeyRejected`], so the window signs out rather than looping.

use crate::{gateway_base, CloudError, TIMEOUT};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Read;
use std::sync::Mutex;
use std::time::{Duration, Instant};

include!("gateway_contract.generated.rs");
const REFRESH_MARGIN: Duration = Duration::from_secs(TENANT_SESSION_REFRESH_MARGIN_SECONDS);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workspace {
    pub id: i64,
    pub name: String,
    #[serde(default)]
    pub role: Option<String>,
}

#[derive(Clone)]
struct Token {
    value: String,
    tenant_id: i64,
    user_id: Option<String>,
    expires_at: Instant,
}

struct SessionState {
    workspace: Option<i64>,
    token: Option<Token>,
    revision: u64,
}

pub struct Session {
    key: String,
    base: String,
    state: Mutex<SessionState>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Minted {
    token: String,
    #[serde(default)]
    expires_in: Option<u64>,
    #[serde(default)]
    tenant_id: Option<i64>,
    #[serde(default)]
    user_id: Option<String>,
}

impl Session {
    pub fn new(key: String, workspace: Option<i64>) -> Self {
        Self {
            key,
            base: gateway_base(),
            state: Mutex::new(SessionState { workspace, token: None, revision: 0 }),
        }
    }

    pub fn key(&self) -> &str {
        &self.key
    }

    /// Work in `id` from now on (the next call re-scopes).
    pub fn set_workspace(&self, id: Option<i64>) {
        let mut state = self.state.lock().unwrap();
        state.workspace = id;
        state.token = None;
        state.revision = state.revision.wrapping_add(1);
    }

    pub fn workspace(&self) -> Option<i64> {
        self.state.lock().unwrap().workspace
    }

    fn mint(&self, path: &str, bearer: Option<&str>, body: Value) -> Result<Minted, CloudError> {
        let mut req = ureq::post(&format!("{}{path}", self.base)).timeout(TIMEOUT);
        if let Some(b) = bearer {
            req = req.set("authorization", &format!("Bearer {b}"));
        }
        req.send_json(body).map_err(CloudError::from_ureq)?.into_json().map_err(|e| CloudError::Unreachable(e.to_string()))
    }

    fn rescope(&self, tenant_id: i64, token: &str) -> Result<Minted, CloudError> {
        match self.mint(WORKSPACE_TOKEN_PATH, Some(token), json!({ "tenantId": tenant_id })) {
            Err(CloudError::Status { code: 404, .. }) => {
                self.mint(&format!("/api/vscode/tenants/{tenant_id}/token"), Some(token), json!({}))
            }
            result => result,
        }
    }

    fn exchange_base(&self) -> Result<Minted, CloudError> {
        match self.mint("/api/auth/tenant-api-key-token", None, json!({ "apiKey": self.key })) {
            Err(CloudError::Status { code: 400 | 401, .. }) => Err(CloudError::KeyRejected),
            Ok(ref minted) if !minted.tenant_id.is_some_and(|id| id > 0) || minted.token.is_empty() => {
                Err(CloudError::Unreachable("Invalid editor key exchange".into()))
            }
            other => other,
        }
    }

    fn exchange(&self, wanted: Option<i64>) -> Result<Token, CloudError> {
        let mut base = self.exchange_base()?;
        let Some(tenant) = wanted.filter(|id| Some(*id) != base.tenant_id) else {
            return Self::token_from(base, wanted, None);
        };
        let minted = match self.rescope(tenant, &base.token) {
            Err(error) if error.is_unauthorized() || error.reason() == Some("session_stale") => {
                base = self.exchange_base()?;
                self.rescope(tenant, &base.token)?
            }
            other => other?,
        };
        Self::token_from(minted, Some(tenant), base.user_id)
    }

    fn token_from(minted: Minted, expected: Option<i64>, user_id: Option<String>) -> Result<Token, CloudError> {
        let tenant_id = minted.tenant_id.or(expected).filter(|id| *id > 0)
            .ok_or_else(|| CloudError::Unreachable("Workspace token omitted its workspace".into()))?;
        if minted.token.is_empty() || expected.is_some_and(|id| id != tenant_id) {
            return Err(CloudError::Unreachable("Invalid workspace token".into()));
        }
        Ok(Token {
            value: minted.token,
            tenant_id,
            user_id: minted.user_id.or(user_id),
            expires_at: Instant::now() + Duration::from_secs(minted.expires_in.unwrap_or(TENANT_SESSION_TTL_SECONDS)),
        })
    }

    fn bearer(&self, rejected: Option<(&Token, u64)>) -> Result<(Token, u64), CloudError> {
        let mut state = self.state.lock().unwrap();
        if let Some((_, revision)) = rejected {
            if revision != state.revision {
                return Err(CloudError::Status {
                    code: 409, message: "Workspace changed while refreshing the session".into(),
                    reason: Some("workspace_changed".into()),
                });
            }
        }
        if let Some(token) = state.token.as_ref() {
            let needs_refresh = rejected.is_some_and(|(previous, _)| previous.value == token.value);
            if !needs_refresh && token.expires_at > Instant::now() + REFRESH_MARGIN {
                return Ok((token.clone(), state.revision));
            }
        }
        let token = self.exchange(state.workspace)?;
        if rejected.is_some_and(|(previous, _)| previous.tenant_id != token.tenant_id) {
            return Err(CloudError::Status {
                code: 409, message: "Workspace changed while refreshing the session".into(),
                reason: Some("workspace_changed".into()),
            });
        }
        state.token = Some(token.clone());
        Ok((token, state.revision))
    }

    fn with_bearer<T>(&self, send: impl Fn(&str) -> Result<T, CloudError>) -> Result<T, CloudError> {
        let (token, revision) = self.bearer(None)?;
        match send(&token.value) {
            Err(error) if error.is_unauthorized() => {
                let (fresh, _) = self.bearer(Some((&token, revision)))?;
                send(&fresh.value)
            }
            other => other,
        }
    }

    /// The workspace the session is working in now, and the person's id.
    pub fn who(&self) -> Result<(i64, Option<String>), CloudError> {
        let (token, _) = self.bearer(None)?;
        Ok((token.tenant_id, token.user_id))
    }

    fn send(&self, token: &str, method: &str, path: &str, body: Option<&Value>, timeout: Duration) -> Result<Value, CloudError> {
        let req = ureq::request(method, &format!("{}{path}", self.base))
            .timeout(timeout)
            .set("authorization", &format!("Bearer {token}"))
            .set("accept", "application/json");
        let res = match body {
            Some(b) => req.send_json(b.clone()),
            None => req.call(),
        };
        let resp = res.map_err(CloudError::from_ureq)?;
        let text = resp.into_string().map_err(|e| CloudError::Unreachable(e.to_string()))?;
        Ok(if text.trim().is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::String(text)) })
    }

    /// Call the platform API as the signed-in person. A 401 re-exchanges the token once.
    pub fn api(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, CloudError> {
        self.api_with_timeout(method, path, body, TIMEOUT)
    }

    /// [`Session::api`] for a call the platform takes longer over (training, audits).
    pub fn api_with_timeout(&self, method: &str, path: &str, body: Option<Value>, timeout: Duration) -> Result<Value, CloudError> {
        self.with_bearer(|token| self.send(token, method, path, body.as_ref(), timeout))
    }

    /// Download a file the platform API serves (a model artifact), as the signed-in person,
    /// up to `max_bytes`. A 401 re-exchanges the token once.
    pub fn api_bytes(&self, path: &str, max_bytes: u64, timeout: Duration) -> Result<Vec<u8>, CloudError> {
        self.with_bearer(|token| {
            let resp = ureq::get(&format!("{}{path}", self.base))
                .timeout(timeout)
                .set("authorization", &format!("Bearer {token}"))
                .call()
                .map_err(CloudError::from_ureq)?;
            let mut buf = Vec::new();
            resp.into_reader().take(max_bytes + 1).read_to_end(&mut buf).map_err(|e| CloudError::Unreachable(e.to_string()))?;
            if buf.len() as u64 > max_bytes {
                return Err(CloudError::Status { code: 413, message: format!("{path} is larger than {max_bytes} bytes"), reason: None });
            }
            Ok(buf)
        })
    }

    pub fn workspaces(&self) -> Result<Vec<Workspace>, CloudError> {
        let base = self.exchange_base()?;
        let v = match self.send(&base.token, "GET", "/api/tenants", None, TIMEOUT) {
            Err(CloudError::Status { code: 404, .. }) => {
                self.send(&base.token, "GET", "/api/vscode/tenants", None, TIMEOUT)?
            }
            other => other?,
        };
        Ok(serde_json::from_value(v.get("tenants").cloned().unwrap_or(Value::Array(vec![]))).unwrap_or_default())
    }

    /// A call to the LLM gateway (`/llm/v1/...`), where the key itself is the credential —
    /// the completions and the platform tools the Brain drives ([`crate::llm`],
    /// [`crate::tools`]). A refused key is [`CloudError::KeyRejected`].
    pub(crate) fn gateway(&self, method: &str, path: &str, body: Option<&Value>, timeout: Duration) -> Result<ureq::Response, CloudError> {
        let req = ureq::request(method, &format!("{}/llm/v1{path}", self.base)).timeout(timeout).set("authorization", &format!("Bearer {}", self.key));
        let res = match body {
            Some(b) => req.send_json(b.clone()),
            None => req.call(),
        };
        match res {
            Err(ureq::Error::Status(401, _)) => Err(CloudError::KeyRejected),
            other => other.map_err(CloudError::from_ureq),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_workspace_in_minted_credentials() {
        let fixtures: Value = serde_json::from_str(include_str!("../fixtures/gateway-contract.json")).unwrap();
        for case in fixtures["workspaceTokens"].as_array().unwrap() {
            let minted: Minted = serde_json::from_value(case["body"].clone()).unwrap();
            let expected = case["expectedTenant"].as_i64();
            let token = Session::token_from(minted, expected, None);
            assert_eq!(token.ok().map(|value| value.tenant_id), case["resolvedTenant"].as_i64());
        }
    }

    #[test]
    fn drops_a_refresh_after_workspace_selection_changes() {
        let session = Session::new("fixture".into(), Some(7));
        session.state.lock().unwrap().token = Some(Token {
            value: "fixture-token".into(),
            tenant_id: 7,
            user_id: None,
            expires_at: Instant::now() + Duration::from_secs(3600),
        });
        let calls = std::cell::Cell::new(0);
        let result: Result<(), CloudError> = session.with_bearer(|_| {
            calls.set(calls.get() + 1);
            session.set_workspace(Some(9));
            Err(CloudError::Status { code: 401, message: "expired".into(), reason: None })
        });
        assert_eq!(calls.get(), 1);
        assert_eq!(result.unwrap_err().reason(), Some("workspace_changed"));
    }
}
