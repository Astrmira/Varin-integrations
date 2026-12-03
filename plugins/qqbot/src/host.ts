import { enterpriseHost } from '../../../shared/enterprise-host.js';
import source from '../varin.extension.json' with { type: 'json' };
import { QQClient } from './client.js';

export default enterpriseHost(source, QQClient, 2000);
