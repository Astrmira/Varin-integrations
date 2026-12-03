export const hostRange = '>=0.9.59 <0.10.0';

// These fields are shared by every plugin. Provider inputs, destinations and
// user-facing descriptions are authored in the plugin's own manifest.
export function syncPluginContract(manifest) {
  manifest.engines.varin = hostRange;
  const services = manifest.provides?.services ?? [];
  const connection = services.find(service => service.id === manifest.id + '.connection');
  const methods = connection?.contract?.methods;
  if (methods?.disconnect && !methods.remove) {
    methods.remove = { inputSchema: true, outputSchema: true };
  }
  const delivery = services.find(service => service.id === manifest.id + '.delivery')?.tool;
  const artifacts = services.find(service => service.id === manifest.id + '.artifacts');
  if (delivery?.afterRun && artifacts?.tool) {
    const { name, description } = artifacts.tool;
    artifacts.tool = { ...delivery, name, description, afterRun: { ...delivery.afterRun, includeReply: false } };
  }
  return manifest;
}
