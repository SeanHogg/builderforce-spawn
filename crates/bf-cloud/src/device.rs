//! Sign in through the browser: the platform's device flow (RFC 8628), the one every
//! Builderforce client uses. `start` asks for a code pair; the person approves the code on
//! `/activate` (which names this app); `poll` hands the minted key over exactly once.

use crate::{gateway_base, AppIdentity, CloudError, TIMEOUT};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceStart {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: String,
    #[serde(default = "default_interval")]
    pub interval: u64,
    #[serde(default = "default_expires")]
    pub expires_in: u64,
}

fn default_interval() -> u64 {
    5
}
fn default_expires() -> u64 {
    600
}

#[derive(Debug)]
pub enum DevicePoll {
    Approved { key: String, tenant_id: i64 },
    Pending,
    /// Polled too soon: wait longer before the next poll.
    SlowDown,
    Denied,
    Expired,
}

#[derive(Deserialize)]
struct Approved {
    access_key: String,
    tenant_id: i64,
}

fn poll_status(status: u16) -> Option<DevicePoll> {
    match status {
        428 => Some(DevicePoll::Pending),
        429 => Some(DevicePoll::SlowDown),
        403 => Some(DevicePoll::Denied),
        410 => Some(DevicePoll::Expired),
        _ => None,
    }
}

pub fn start(app: &AppIdentity) -> Result<DeviceStart, CloudError> {
    ureq::post(&format!("{}/api/auth/device/code", gateway_base()))
        .timeout(TIMEOUT)
        .send_json(json!({ "client": app.client }))
        .map_err(CloudError::from_ureq)?
        .into_json()
        .map_err(|e| CloudError::Unreachable(e.to_string()))
}

pub fn poll(device_code: &str) -> Result<DevicePoll, CloudError> {
    let res = ureq::post(&format!("{}/api/auth/device/token", gateway_base()))
        .timeout(TIMEOUT)
        .send_json(json!({ "device_code": device_code }));
    match res {
        Ok(r) => {
            let a: Approved = r.into_json().map_err(|e| CloudError::Unreachable(e.to_string()))?;
            Ok(DevicePoll::Approved { key: a.access_key, tenant_id: a.tenant_id })
        }
        Err(ureq::Error::Status(status, resp)) => match poll_status(status) {
            Some(outcome) => Ok(outcome),
            None => Err(CloudError::from_ureq(ureq::Error::Status(status, resp))),
        },
        Err(e) => Err(CloudError::from_ureq(e)),
    }
}

#[cfg(test)]
mod tests {
    use super::{poll_status, Approved, DevicePoll, DeviceStart};

    #[test]
    fn matches_the_shared_device_flow_contract() {
        let contract = crate::tests::gateway_contract();
        let start: DeviceStart = serde_json::from_value(contract["deviceCode"].clone()).unwrap();
        assert_eq!(start.device_code, "dc");
        assert_eq!(start.verification_uri_complete, "https://app/activate?c=ABCD");
        let approved: Approved = serde_json::from_value(contract["approved"].clone()).unwrap();
        assert_eq!((approved.access_key.as_str(), approved.tenant_id), ("fixture-key", 7));
        let status = |name: &str| contract["pollStatus"][name].as_u64().unwrap() as u16;
        assert!(matches!(poll_status(status("pending")), Some(DevicePoll::Pending)));
        assert!(matches!(poll_status(status("slow_down")), Some(DevicePoll::SlowDown)));
        assert!(matches!(poll_status(status("denied")), Some(DevicePoll::Denied)));
        assert!(matches!(poll_status(status("expired")), Some(DevicePoll::Expired)));
    }
}
