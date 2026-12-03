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
import { AdzunaAdapter } from './adzuna';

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
  jazzhr: new JazzHRAdapter(),
  rippling: new RipplingAdapter(),
  eightfold: new EightfoldAdapter(),
  oracle: new OracleCloudAdapter(),
  pinpoint: new PinpointAdapter(),
  icims: new IcimsAdapter(),
  successfactors: new SuccessFactorsAdapter(),
  adzuna: new AdzunaAdapter(),
  remotive: new RemotiveAdapter(),
  arbeitnow: new ArbeitnowAdapter(),
  remoteok: new RemoteOKAdapter(),
  weworkremotely: new WeWorkRemotelyAdapter(),
};

export function getAdapter(type: SourceType): SourceAdapter | null {
  return adapterRegistry[type] || null;
}

export {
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
  AdzunaAdapter,
  RemotiveAdapter,
  ArbeitnowAdapter,
  RemoteOKAdapter,
  WeWorkRemotelyAdapter,
};
