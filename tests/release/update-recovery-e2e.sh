# Sourced by update-e2e.sh inside its single caller-owned gate lock.
# All resources here belong to the current sd99-* synthetic installation.
recovery_update() {
 local overrides=()
 while (( $# )) && [[ $1 == SCOPESIGMA_UPDATE_TEST_*=* ]];do overrides+=("$1");shift;done
 env -i PATH="$PATH" HOME="$HOME" "${overrides[@]}" bash "$scratch/$variant/update.sh" --install-dir "$install" --yes --allow-test-bundle "$@"
}
recovery_record() {
 records=("$install"/updates/*/update.json)
 [[ ${#records[@]} == 1 && -f ${records[0]} ]] || fail 'Expected one recovery record.'
 record=${records[0]}
}
recovery_expect_outcome() {
 node -e 'const r=require(process.argv[1]);if(r.outcome!==process.argv[2])throw Error("Unexpected outcome: "+r.outcome)' "$record" "$1"
}
recovery_data() {
 # Independently compare every stored row of every public/drizzle table, with
 # stable table/row order. No checksum is derived from updater implementation.
 compose exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U scopesigma_owner -d scopesigma <<'SQL'
select format('select %L || md5(coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text)::text, %L)) from %I.%I t;', table_schema||'.'||table_name||':','[]',table_schema,table_name) from
  information_schema.tables where table_schema in ('public','drizzle') and table_type='BASE TABLE' order by table_schema,table_name
\gexec
SQL
}
recovery_run() {
 local point rc before_status after_status expected_outcome=SUCCESS
 printf 'ASSERT operator uid=%s gid=%s; previous rehydrate streamed by the operator to the operations user and restore caller uid with HOME=/tmp\n' "$(id -u)" "$(id -g)" >> "$log"
 recovery_data > "$evidence/$scenario-data-before.txt"
 case "$scenario" in
  recovery-resume-*)
   point=${scenario##*-}
   rc=0;recovery_update SCOPESIGMA_UPDATE_TEST_KILL_AT="step-$point-started" >> "$log" 2>&1 || rc=$?
   [[ $rc == 137 ]] || fail 'Expected SIGKILL at the journalled step.'
   recovery_record
   if recovery_update >> "$log" 2>&1;then fail 'New update accepted an interrupted record.';fi
   before_status=$(sha256sum "$record")
   recovery_update status >> "$log" 2>&1
   after_status=$(sha256sum "$record");[[ $before_status == "$after_status" ]] || fail 'status changed its record.'
   recovery_update resume >> "$log" 2>&1
   ;;
  recovery-mid-swap)
   rc=0;recovery_update SCOPESIGMA_UPDATE_TEST_KILL_AT=step-4-first-file >> "$log" 2>&1 || rc=$?
   [[ $rc == 137 ]] || fail 'Expected SIGKILL after the first live-file rename.'
   recovery_record
   node -e 'const r=require(process.argv[1]);if(r.fileRenames.length!==1||r.fileRenames[0].file!=="compose.yaml"||r.steps["4"].completed)throw Error("Not a mid-swap interruption")' "$record"
   recovery_update status >> "$log" 2>&1
   recovery_update resume >> "$log" 2>&1
   ;;
  recovery-failed-rollback)
   rc=0;recovery_update SCOPESIGMA_UPDATE_TEST_FAIL_AT=rollback-probe >> "$log" 2>&1 || rc=$?
   [[ $rc != 0 ]] || fail 'Expected target and previous probe failures.'
   recovery_record;recovery_expect_outcome STOPPED_NEEDS_DECISION
   node -e 'const fs=require("fs"),crypto=require("crypto"),r=require(process.argv[1]);if(!r.steps["4"].completed||!r.steps["5"].completed||crypto.createHash("sha256").update(fs.readFileSync(process.argv[2])).digest("hex")!==r.files.previous["compose.yaml"])throw Error("Failed rollback did not restore previous files with completed markers")' "$record" "$install/compose.yaml"
   recovery_update status >> "$log" 2>&1
   recovery_update resume >> "$log" 2>&1
   node -e 'const r=require(process.argv[1]);if(!r.resumeReconciliations?.length||!r.steps["6"].completed||!r.steps["7"].completed)throw Error("Forward target reconciliation was skipped")' "$record"
   ;;
  recovery-accepted)
   rc=0;recovery_update SCOPESIGMA_UPDATE_TEST_FAIL_AT=after-acceptance >> "$log" 2>&1 || rc=$?
   [[ $rc != 0 ]] || fail 'Expected post-acceptance failure.'
   recovery_record
   if recovery_update resume --rollback >> "$log" 2>&1;then fail 'Rollback accepted after ACCEPTED.';fi
   if printf '%s\n' "$project" | recovery_update restore "$(basename "$(dirname "$record")")" >> "$log" 2>&1;then fail 'Restore accepted after ACCEPTED.';fi
   recovery_update resume >> "$log" 2>&1
   ;;
  recovery-rollback-source)
   rc=0;recovery_update SCOPESIGMA_UPDATE_TEST_KILL_AT=step-6-started >> "$log" 2>&1 || rc=$?
   [[ $rc == 137 ]] || fail 'Expected pre-migration SIGKILL.'
   recovery_record
   recovery_update resume --rollback >> "$log" 2>&1
   expected_outcome=ROLLED_BACK
   ;;
  recovery-rollback-migrated)
   rc=0;recovery_update SCOPESIGMA_UPDATE_TEST_KILL_AT=step-7-started >> "$log" 2>&1 || rc=$?
   [[ $rc == 137 ]] || fail 'Expected post-migration SIGKILL.'
   recovery_record
   if recovery_update resume --rollback >> "$log" 2>&1;then fail 'Image rollback accepted migrated schema.';fi
   recovery_expect_outcome STOPPED_NEEDS_DECISION
   [[ -z $(docker_cmd ps -aq --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=app) ]] || fail 'App survived refused migrated rollback.'
   recovery_update resume >> "$log" 2>&1
   ;;
  recovery-provision)
   rc=0;recovery_update SCOPESIGMA_UPDATE_TEST_FAIL_AT=after-migration >> "$log" 2>&1 || rc=$?
   [[ $rc != 0 ]] || fail 'Expected failure after committed migrations.'
   recovery_record;recovery_expect_outcome STOPPED_NEEDS_DECISION
   # Reproduce an interrupted grant transaction after the committed migration.
   printf 'revoke select on public.projects from scopesigma_app;\n' | compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U scopesigma_owner -d scopesigma >> "$log"
   recovery_update resume >> "$log" 2>&1
   ;;
  recovery-restore*)
   rc=0;recovery_update SCOPESIGMA_UPDATE_TEST_FAIL_AT=after-migration >> "$log" 2>&1 || rc=$?
   [[ $rc != 0 ]] || fail 'Expected stopped migrated update.'
   recovery_record;recovery_expect_outcome STOPPED_NEEDS_DECISION
   update_id=$(basename "$(dirname "$record")")
   if printf 'wrong-project\n' | recovery_update restore "$update_id" >> "$log" 2>&1;then fail '--yes bypassed typed project confirmation.';fi
   [[ $(printf "select count(*) from pg_database where datname like 'scopesigma_restore_%%';\n" | compose exec -T postgres psql -X -Atq -U scopesigma_owner -d postgres) == 0 ]] || fail 'A rejected confirmation created a database.'
   case "$scenario" in
    recovery-restore) printf '%s\n' "$project" | recovery_update restore "$update_id" >> "$log" 2>&1 ;;
    recovery-restore-retry)
     # Interrupt after creation but before journalling its PASS receipt. Remove
     # only that receipt to model a failed verification without dropping a DB.
     rc=0;printf '%s\n' "$project" | recovery_update SCOPESIGMA_UPDATE_TEST_KILL_AT=restore-created restore "$update_id" >> "$log" 2>&1 || rc=$?
     [[ $rc == 137 ]] || fail 'Expected restore-created SIGKILL.'
     find "$(dirname "$record")/restore/1" -name '*.restore-*.json' -delete
     printf '%s\n' "$project" | recovery_update restore "$update_id" >> "$log" 2>&1
     node -e 'const r=require(process.argv[1]);if(r.restoreAttempts.length!==2||new Set(r.restoreAttempts.map(a=>a.targetDatabase)).size!==2)throw Error("Restore target was reused")' "$record"
     ;;
    *)
     point=${scenario#recovery-restore-}
     rc=0;printf '%s\n' "$project" | recovery_update SCOPESIGMA_UPDATE_TEST_KILL_AT="restore-$point" restore "$update_id" >> "$log" 2>&1 || rc=$?
     [[ $rc == 137 ]] || fail 'Expected restore SIGKILL.'
     recovery_update status >> "$log" 2>&1
     recovery_update resume >> "$log" 2>&1
     ;;
   esac
   [[ $(id -u) == 1001 ]] || fail 'This recovery proof requires the orchestrator-specified operator uid 1001.'
   expected_outcome=RESTORED
   recovery_data > "$evidence/$scenario-data-after.txt"
   cmp "$evidence/$scenario-data-before.txt" "$evidence/$scenario-data-after.txt" || fail 'Restored data differs from pre-update data.'
   node -e 'const r=require(process.argv[1]),a=r.restoreAttempts.at(-1);if(!a.receipt||a.renames.length!==2||a.status!=="RESTORED"||JSON.stringify(r.restoredSnapshot.privileges)!==JSON.stringify(r.quiescentSnapshot.privileges))throw Error("Missing verified restore evidence")' "$record"
   preserved=$(node -e 'console.log(require(process.argv[1]).restoreAttempts.at(-1).failedDatabase)' "$record")
   [[ $(printf "select count(*) from pg_database where datname='%s' and not datallowconn;\n" "$preserved" | compose exec -T postgres psql -X -Atq -U scopesigma_owner -d postgres) == 1 ]] || fail 'Failed database was not preserved with connections disabled.'
   ;;
  *) fail 'Unknown recovery scenario.' ;;
 esac
 recovery_expect_outcome "$expected_outcome"
 cp "$record" "$evidence/$scenario-update.json"
 app=$(compose ps -q app)
 about=$(docker_cmd exec -i "$app" node --input-type=module - about < "$scratch/$variant/update-support.mjs")
 expected_label=$target_label
 [[ $expected_outcome != RESTORED && $expected_outcome != ROLLED_BACK ]] || expected_label=v0.1.0
 printf '%s' "$about" | node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>{if(JSON.parse(b).releaseLabel!==process.argv[1])process.exit(1)})' "$expected_label"
 count_after=$(printf 'select count(*) from drizzle.__drizzle_migrations;\n' | compose exec -T postgres psql -X -Atq -U scopesigma_owner -d scopesigma)
 expected_count=$target_count
 [[ $expected_outcome != RESTORED && $expected_outcome != ROLLED_BACK ]] || expected_count=$count_before
 [[ $count_after == "$expected_count" ]] || fail 'Recovery migration count mismatch.'
 printf '| %s | %s | %s | %s | %s | %s | %s.log |\n' "$scenario" "$variant" "$target_count" "$count_after" "$(git rev-parse --short HEAD)" "$expected_outcome" "$scenario" >> "$evidence/summary.md"
 printf 'PASS %s → %s (%s)\n' "$scenario" "$expected_outcome" "$log"
}
