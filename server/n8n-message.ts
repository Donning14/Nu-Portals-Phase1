export function composeDiscoveryMessage(input: { businessType?: string; goals?: string[]; details?: string }) {
  const parts = [];
  if (input.businessType) parts.push(`Business type: ${input.businessType}`);
  if (input.goals?.length) parts.push(`Goals: ${input.goals.join('; ')}`);
  if (input.details?.trim()) parts.push(input.details.trim());
  return parts.join('\n\n');
}
