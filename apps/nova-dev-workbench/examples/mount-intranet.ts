/** Single-server adapter. Maps the existing directory into the shared Hub catalog. */
import { createWorkbench, endpointPath, intranetHub, type IntranetOptions } from '@nova-cbb/dsh-dev-workbench/hub'

/**
 * @param file SQLite path owned by this service process.
 * @param catalog Existing Hub role, scenario, team and capability operations.
 * @param settings Values from the server's account mapping and approved project list.
 * @returns Mount fetch at path, then drain requests before closing the service.
 */
export function mountIntranet(file: string, catalog: Pick<IntranetOptions, 'catalog' | 'capabilities' | 'save'>,
  settings: {
    members: IntranetOptions['members']
    projects: IntranetOptions['projects']
    authenticate?: IntranetOptions['authenticate']
  }) {
  const hub = intranetHub({
    catalog: access => catalog.catalog(access),
    capabilities: access => catalog.capabilities(access),
    save: (access, entry) => catalog.save(access, entry),
    members: settings.members,
    projects: settings.projects,
    authenticate: settings.authenticate,
  })
  return { path: endpointPath, ...createWorkbench({ file, hub }) }
}
