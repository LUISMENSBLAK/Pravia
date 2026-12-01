-- Preserve approved primary routes and all commercial limits. Enable review
-- only when mini is already approved by an active route, enabled and priced.
-- No model, tariff, FX, wallet credit or general AI permission is created.
WITH latest AS (
  SELECT DISTINCT ON (operation_code) operation_code, routing_rules_json
  FROM pravia_os.ai_routing_policy_versions
  WHERE operation_code IN ('DOCUMENT_STRUCTURED_EXTRACTION', 'PROPERTY_DOCUMENT_EXTRACTION')
    AND active = true AND effective_from <= CURRENT_TIMESTAMP
  ORDER BY operation_code, version DESC
), approved AS (
  SELECT 1 FROM pravia_os.ai_model_registry m
  WHERE m.provider_code = 'OPENAI' AND m.model_code = 'gpt-5.4-mini' AND m.enabled = true
    AND EXISTS (
      SELECT 1 FROM pravia_os.resource_cost_versions c
      WHERE c.resource_code = 'AI_MODEL:gpt-5.4-mini' AND c.provider_code = 'OPENAI'
        AND c.unit = 'MILLION_TOKENS' AND c.effective_from <= CURRENT_TIMESTAMP
        AND (c.effective_to IS NULL OR c.effective_to > CURRENT_TIMESTAMP)
    )
    AND EXISTS (
      SELECT 1 FROM (
        SELECT DISTINCT ON (operation_code) routing_rules_json
        FROM pravia_os.ai_routing_policy_versions
        WHERE active = true AND effective_from <= CURRENT_TIMESTAMP
        ORDER BY operation_code, version DESC
      ) p
      WHERE p.routing_rules_json @> '{"candidates":[{"providerCode":"OPENAI","modelCode":"gpt-5.4-mini"}]}'::jsonb
        OR p.routing_rules_json @> '{"escalation_candidates":[{"providerCode":"OPENAI","modelCode":"gpt-5.4-mini"}]}'::jsonb
    )
)
INSERT INTO pravia_os.ai_routing_policy_versions (operation_code, version, routing_rules_json, effective_from, active)
SELECT l.operation_code,
  (SELECT COALESCE(MAX(v.version),0) + 1 FROM pravia_os.ai_routing_policy_versions v WHERE v.operation_code = l.operation_code),
  l.routing_rules_json || '{"escalation_candidates":[{"providerCode":"OPENAI","modelCode":"gpt-5.4-mini"}]}'::jsonb,
  CURRENT_TIMESTAMP, true
FROM latest l
WHERE NOT (l.routing_rules_json ? 'escalation_candidates') AND EXISTS (SELECT 1 FROM approved)
ON CONFLICT (operation_code,version) DO NOTHING;
