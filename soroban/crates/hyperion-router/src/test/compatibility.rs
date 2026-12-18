//! Read-only build and schema compatibility fixtures for local reconciliation.
extern crate std;
use super::setup::World;
use crate::{
    storage, BuildCompatibility, DataKey, HyperionError, CURRENT_SCHEMA_VERSION,
    LEGACY_SCHEMA_VERSION, ROUTER_BUILD_VERSION,
};
use soroban_sdk::testutils::storage::Instance as _;

fn set_instance_ttl(w: &World, ttl: u32) {
    w.env.as_contract(&w.router_id, || {
        w.env.storage().instance().extend_ttl(ttl, ttl);
    });
}

#[test]
fn current_router_reports_compatible_without_modifying_storage_or_ttl() {
    let w = World::new();
    set_instance_ttl(&w, 100_000);
    let before = w.env.to_snapshot();
    let before_ttl = w
        .env
        .as_contract(&w.router_id, || w.env.storage().instance().get_ttl());
    let report = w.router().get_build_compatibility();
    assert_eq!(
        report,
        BuildCompatibility {
            build_version: ROUTER_BUILD_VERSION,
            schema_version: CURRENT_SCHEMA_VERSION,
            compatible: true,
        }
    );
    let after = w.env.to_snapshot();
    assert_eq!(before.ledger, after.ledger);
    assert_eq!(before.events, after.events);
    assert_eq!(
        w.env
            .as_contract(&w.router_id, || { w.env.storage().instance().get_ttl() }),
        before_ttl
    );
}

#[test]
fn historical_entries_are_unsupported_and_reads_leave_them_untouched() {
    let w = World::new();
    set_instance_ttl(&w, 100_000);
    for (version, pending) in [
        (LEGACY_SCHEMA_VERSION, false),
        (2, false),
        (2, true),
        (CURRENT_SCHEMA_VERSION + 1, false),
    ] {
        w.env.as_contract(&w.router_id, || {
            storage::set_schema_version(&w.env, version);
            if pending {
                storage::set_migration_state(
                    &w.env,
                    &crate::MigrationStatus {
                        current_version: version,
                        target_version: CURRENT_SCHEMA_VERSION,
                        migration_pending: true,
                        migrated_transfers: 0,
                        migrated_claims: 0,
                        total_transfers: 0,
                        total_claims: 0,
                    },
                );
            } else {
                w.env.storage().instance().remove(&DataKey::MigrationState);
            }
        });
        let before = w.env.to_snapshot();
        let before_ttl = w
            .env
            .as_contract(&w.router_id, || w.env.storage().instance().get_ttl());
        let report = w.router().get_build_compatibility();
        assert_eq!(
            report,
            BuildCompatibility {
                build_version: ROUTER_BUILD_VERSION,
                schema_version: version,
                compatible: false,
            }
        );
        let after = w.env.to_snapshot();
        assert_eq!(before.ledger, after.ledger);
        assert_eq!(before.events, after.events);
        assert_eq!(
            w.env
                .as_contract(&w.router_id, || { w.env.storage().instance().get_ttl() }),
            before_ttl
        );
    }
}

#[test]
fn pending_migration_is_unsupported_even_at_current_schema() {
    let w = World::new();
    w.env.as_contract(&w.router_id, || {
        storage::set_migration_state(
            &w.env,
            &crate::MigrationStatus {
                current_version: CURRENT_SCHEMA_VERSION,
                target_version: CURRENT_SCHEMA_VERSION,
                migration_pending: true,
                migrated_transfers: 0,
                migrated_claims: 0,
                total_transfers: 0,
                total_claims: 0,
            },
        );
    });
    let report = w.router().get_build_compatibility();
    assert_eq!(report.schema_version, CURRENT_SCHEMA_VERSION);
    assert!(!report.compatible);
}

#[test]
fn missing_liability_marker_and_uninitialized_router_are_unsupported() {
    let w = World::new();
    w.env.as_contract(&w.router_id, || {
        w.env
            .storage()
            .instance()
            .remove(&DataKey::LiabilityTracking);
    });
    let report = w.router().get_build_compatibility();
    assert_eq!(report.schema_version, CURRENT_SCHEMA_VERSION);
    assert!(!report.compatible);

    let uninitialized = World::uninitialised();
    let report = uninitialized.router().get_build_compatibility();
    assert_eq!(report.schema_version, 0);
    assert!(!report.compatible);
    assert_eq!(
        uninitialized.router().try_get_config(),
        Err(Ok(HyperionError::NotInitialized))
    );
}
