/**
 * detectRemote: "distributed" means remote only when it names a distributed team.
 *
 * Before this, the bare word matched, so "Distributed Systems Engineer" - a role about distributed systems - was
 * stored remote and appeared in remote-only searches that should have excluded it. These tests pin both directions:
 * the systems wording is not remote, the team wording still is.
 */
import { describe, expect, it } from 'vitest';
import { detectRemote } from '../../../../scripts/utils/sanitizer';

describe('detectRemote, distributed wording', () => {
  it('does not read a distributed-systems title as remote', () => {
    expect(detectRemote('Distributed Systems Engineer')).toBe(false);
    expect(detectRemote('Senior Distributed Systems Engineer')).toBe(false);
    expect(detectRemote('Staff Distributed Systems Engineer')).toBe(false);
    expect(detectRemote('Distributed Computing Engineer')).toBe(false);
    expect(detectRemote('Engineer', 'Distributed Systems')).toBe(false);
  });

  it('does not read a bare "distributed" location as remote', () => {
    expect(detectRemote('Software Engineer', 'Distributed')).toBe(false);
  });

  it('keeps the phrases that name a distributed team', () => {
    expect(detectRemote('Engineer', 'Distributed Team')).toBe(true);
    expect(detectRemote('Distributed Team Lead')).toBe(true);
    expect(detectRemote('Engineer', 'Distributed Workforce')).toBe(true);
    expect(detectRemote('Engineer', 'Fully Distributed')).toBe(true);
    expect(detectRemote('Fully Distributed Engineer')).toBe(true);
  });

  it('keeps remote-first and work from anywhere', () => {
    expect(detectRemote('Remote-First Engineer')).toBe(true);
    expect(detectRemote('Engineer', 'Remote First')).toBe(true);
    expect(detectRemote('Engineer', 'Work from anywhere')).toBe(true);
  });

  it('leaves the rest of the remote wording alone', () => {
    expect(detectRemote('Remote Software Engineer')).toBe(true);
    expect(detectRemote('Engineer', 'WFH')).toBe(true);
    expect(detectRemote('Engineer', 'Work from home')).toBe(true);
    expect(detectRemote('Engineer', 'Telecommute')).toBe(true);
    expect(detectRemote('Engineer', 'San Francisco')).toBe(false);
    expect(detectRemote('Engineer')).toBe(false);
  });

  it('does not read a refusal, remote sensing or a remotely operated vehicle as remote (31 Dec 2026)', () => {
    expect(detectRemote('Software Engineer', 'Bangalore (No remote)')).toBe(false);
    expect(detectRemote('Engineer, not remote', 'Delhi')).toBe(false);
    expect(detectRemote('Engineer', 'Pune, non-remote')).toBe(false);
    expect(detectRemote('Remote Sensing Scientist', 'Pune, India')).toBe(false);
    expect(detectRemote('Remotely Operated Vehicle Technician', 'Houston')).toBe(false);
  });

  it('still reads remote when the same text also offers it', () => {
    expect(detectRemote('Remote Sensing Scientist (Remote)')).toBe(true);
    expect(detectRemote('Remote Sensing Scientist', 'Work from home')).toBe(true);
    expect(detectRemote('Remotely Operated Vehicle Analyst', 'Remote - India')).toBe(true);
  });

  it('still lets an explicit flag win', () => {
    expect(detectRemote('Engineer', 'Distributed Systems', true)).toBe(true);
    expect(detectRemote('Engineer', 'Remote', false)).toBe(false);
  });
});
