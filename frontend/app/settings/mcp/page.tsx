import SettingsSubpage from '../../ui/SettingsSubpage';
import McpCard from '../../ui/McpCard';

export default function McpSettingsPage() {
  if (process.env.NEXT_PUBLIC_STATIC_EXPORT === '1') {
    return <SettingsSubpage titleKey="rows.mcp.title" introKey="pages.mcpUnavailable">{null}</SettingsSubpage>;
  }
  return (
    <SettingsSubpage titleKey="rows.mcp.title" introKey="pages.mcpIntro">
      <McpCard />
    </SettingsSubpage>
  );
}
