import { SourceAdapter } from './types';
import { SourceType } from '../types';
import { GreenhouseAdapter } from './greenhouse';
import { LeverAdapter } from './lever';
import { AshbyAdapter } from './ashby';
import { SmartRecruitersAdapter } from './smartrecruiters';
import { RecruiteeAdapter } from './recruitee';
import { WorkableAdapter } from './workable';
import { BreezyAdapter } from './breezy';
import { TeamtailorAdapter } from './teamtailor';
import { PersonioAdapter } from './personio';
import { BambooHRAdapter } from './bamboohr';
import { JoinAdapter } from './join';
import { GemAdapter } from './gem';
import { KekaAdapter } from './keka';
import { ZohoRecruitAdapter } from './zohorecruit';
import { GreythrAdapter } from './greythr';
import { FreshteamAdapter } from './freshteam';
import { RecruiterboxAdapter } from './recruiterbox';
import { JazzHRAdapter } from './jazzhr';
import { RipplingAdapter } from './rippling';
import { IcimsAdapter } from './icims';
import { SuccessFactorsAdapter } from './successfactors';
import { EightfoldAdapter } from './eightfold';
import { OracleCloudAdapter } from './oracle';
import { PinpointAdapter } from './pinpoint';
import { RemotiveAdapter } from './remotive';
import { ArbeitnowAdapter } from './arbeitnow';
import { RemoteOKAdapter } from './remoteok';
import { WeWorkRemotelyAdapter } from './weworkremotely';
import { JsonLdAdapter } from './jsonld';
import { HtmlListAdapter } from './htmllist';
import { CareersPageAdapter } from './careerspage';
import { KulaAdapter } from './kula';
import { ComeetAdapter } from './comeet';
import { PaylocityAdapter } from './paylocity';
import { ManatalAdapter } from './manatal';
import { CareerPlugAdapter } from './careerplug';
import { SoftgardenAdapter } from './softgarden';
import { EmbeddedJsonAdapter } from './embeddedjson';
import { JsonApiAdapter } from './jsonapi';
import { WpJobsAdapter } from './wpjobs';
import { SiteAdapterAdapter } from './siteadapter';

const adapterRegistry: Record<string, SourceAdapter> = {
  greenhouse: new GreenhouseAdapter(),
  lever: new LeverAdapter(),
  ashby: new AshbyAdapter(),
  smartrecruiters: new SmartRecruitersAdapter(),
  recruitee: new RecruiteeAdapter(),
  workable: new WorkableAdapter(),
  breezy: new BreezyAdapter(),
  teamtailor: new TeamtailorAdapter(),
  personio: new PersonioAdapter(),
  bamboohr: new BambooHRAdapter(),
  join: new JoinAdapter(),
  gem: new GemAdapter(),
  keka: new KekaAdapter(),
  zoho_recruit: new ZohoRecruitAdapter(),
  greythr: new GreythrAdapter(),
  freshteam: new FreshteamAdapter(),
  recruiterbox: new RecruiterboxAdapter(),
  jazzhr: new JazzHRAdapter(),
  rippling: new RipplingAdapter(),
  eightfold: new EightfoldAdapter(),
  oracle: new OracleCloudAdapter(),
  pinpoint: new PinpointAdapter(),
  icims: new IcimsAdapter(),
  successfactors: new SuccessFactorsAdapter(),
  jsonld: new JsonLdAdapter(),
  htmllist: new HtmlListAdapter(),
  careerspage: new CareersPageAdapter(),
  kula: new KulaAdapter(),
  comeet: new ComeetAdapter(),
  paylocity: new PaylocityAdapter(),
  manatal: new ManatalAdapter(),
  careerplug: new CareerPlugAdapter(),
  softgarden: new SoftgardenAdapter(),
  embeddedjson: new EmbeddedJsonAdapter(),
  jsonapi: new JsonApiAdapter(),
  wpjobs: new WpJobsAdapter(),
  site_adapter: new SiteAdapterAdapter(),
  remotive: new RemotiveAdapter(),
  arbeitnow: new ArbeitnowAdapter(),
  remoteok: new RemoteOKAdapter(),
  weworkremotely: new WeWorkRemotelyAdapter(),
};

export function getAdapter(type: SourceType): SourceAdapter | null {
  return adapterRegistry[type] || null;
}

export {
  SiteAdapterAdapter,
  JsonLdAdapter,
  HtmlListAdapter,
  CareersPageAdapter,
  KulaAdapter,
  ComeetAdapter,
  PaylocityAdapter,
  ManatalAdapter,
  CareerPlugAdapter,
  SoftgardenAdapter,
  EmbeddedJsonAdapter,
  JsonApiAdapter,
  WpJobsAdapter,
  GreenhouseAdapter,
  LeverAdapter,
  AshbyAdapter,
  SmartRecruitersAdapter,
  RecruiteeAdapter,
  WorkableAdapter,
  BreezyAdapter,
  TeamtailorAdapter,
  PersonioAdapter,
  BambooHRAdapter,
  JoinAdapter,
  GemAdapter,
  KekaAdapter,
  ZohoRecruitAdapter,
  JazzHRAdapter,
  RipplingAdapter,
  EightfoldAdapter,
  OracleCloudAdapter,
  PinpointAdapter,
  IcimsAdapter,
  SuccessFactorsAdapter,
  RemotiveAdapter,
  ArbeitnowAdapter,
  RemoteOKAdapter,
  WeWorkRemotelyAdapter,
};
