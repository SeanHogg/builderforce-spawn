use std::fmt;
use serde_json::Value;

/// Why a call to builderforce.ai did not succeed — split the way the window must react:
/// a refused key signs out, an unreachable platform keeps the session and says so.
#[derive(Debug)]
pub enum CloudError {
    /// Nobody is signed in.
    SignedOut,
    /// The platform refused the saved key (revoked or deleted): sign in again.
    KeyRejected,
    /// The platform could not be reached (offline, DNS, timeout).
    Unreachable(String),
    /// The platform answered with an error. `reason` is the body's stable `code`, when
    /// it sent one (`membership_required`, `insufficient_tokens`, …), for a window that
    /// says it in the person's language rather than echoing `message`.
    Status { code: u16, message: String, reason: Option<String> },
}

impl fmt::Display for CloudError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CloudError::SignedOut => write!(f, "not signed in to Builderforce"),
            CloudError::KeyRejected => write!(f, "Builderforce no longer accepts this sign-in; sign in again"),
            CloudError::Unreachable(e) => write!(f, "Builderforce could not be reached: {e}"),
            CloudError::Status { code, message, .. } => write!(f, "Builderforce answered {code}: {message}"),
        }
    }
}

impl std::error::Error for CloudError {}

impl CloudError {
    /// A ureq failure, classified. The body's `error` field is the platform's message.
    pub(crate) fn from_ureq(err: ureq::Error) -> Self {
        match err {
            ureq::Error::Status(code, resp) => {
                let text = resp.into_string().unwrap_or_default();
                Self::from_status(code, &text)
            }
            ureq::Error::Transport(t) => CloudError::Unreachable(t.to_string()),
        }
    }

    fn from_status(code: u16, text: &str) -> Self {
        let body = serde_json::from_str::<Value>(text).unwrap_or(Value::Null);
        let error = &body["error"];
        let message = [&body["message"], &error["message"], error]
            .into_iter()
            .filter_map(Value::as_str)
            .find(|value| !value.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| text.chars().take(200).collect());
        let reason = [&body["code"], &error["code"]].into_iter().find_map(|value| match value {
            Value::String(code) => Some(code.clone()),
            Value::Number(code) => Some(code.to_string()),
            _ => None,
        });
        Self::Status { code, message, reason }
    }

    /// The platform's stable refusal code, when it sent one.
    pub fn reason(&self) -> Option<&str> {
        match self {
            CloudError::Status { reason, .. } => reason.as_deref(),
            _ => None,
        }
    }

    pub fn is_unauthorized(&self) -> bool {
        matches!(self, CloudError::Status { code: 401, .. })
    }
}

#[cfg(test)]
mod tests {
    use super::CloudError;

    #[test]
    fn flattens_flat_and_nested_gateway_errors() {
        let bodies = [
            r#"{"message":"Retry sign-in","error":"refused","code":"session_stale"}"#,
            r#"{"error":{"message":"Retry sign-in","code":"session_stale"}}"#,
        ];
        for body in bodies {
            let error = CloudError::from_status(403, body);
            assert_eq!(error.reason(), Some("session_stale"));
            assert_eq!(error.to_string(), "Builderforce answered 403: Retry sign-in");
        }
    }
}
