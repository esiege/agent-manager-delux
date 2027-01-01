import { describe, expect, it } from 'vitest';
import { countIn, filterStep, mergeProjects, NO_PROJECT, projectOnPage, searchForProject, searchRenamed, setRenamedProjects, setSiteProject, siteProject, spelledAs, splitRecent, withRecent, type StepInput } from '../src/lib/siteProject';

const step = (over: Partial<StepInput>) => filterStep({ pathname: '/loops', search: '', prev: null, navigation: 'PUSH', saved: null, project: null, ...over });
const on = (pathname: string, search: string) => ({ pathname, search });

describe('the site-wide project', () => {
  it('goes into the link of a tab opened without one, with the filters it was left with', () => {
    expect(step({ project: 'Game' })).toEqual({ search: 'project=Game' });
    expect(step({ pathname: '/feedback', project: 'Game', saved: 'status=waiting' })).toEqual({ search: 'status=waiting&game=Game' });
    expect(step({ project: 'Game', search: '?days=7' })).toEqual({ search: 'days=7&project=Game' });
  });

  it('replaces the project a tab was left with, and drops what only meant something in it', () => {
    expect(step({ pathname: '/tasks', project: 'Game', saved: 'project=Old&group=Sprint+1&view=metrics' })).toEqual({ search: 'view=metrics&project=Game' });
    expect(step({ pathname: '/tasks', project: 'Game', saved: 'project=Game&group=Sprint+1' })).toEqual({ search: 'project=Game&group=Sprint+1' });
    expect(step({ project: null, saved: 'project=Old&days=7' })).toEqual({ search: 'days=7' });
  });

  it('follows a link that names a project, and a pick made on the page', () => {
    expect(step({ search: '?project=Other', project: 'Game' })).toEqual({ project: 'Other' });
    expect(step({ search: '?project=Other', prev: on('/loops', ''), navigation: 'REPLACE' })).toEqual({ project: 'Other', save: 'project=Other' });
  });

  it('is every project again once the page drops it from its link', () => {
    expect(step({ search: '?view=metrics', pathname: '/tasks', prev: on('/tasks', '?view=metrics&project=Game'), navigation: 'REPLACE', project: 'Game' })).toEqual({
      project: null,
      save: 'view=metrics',
    });
  });

  it('leaves a link to one item as sent, and comes back after it', () => {
    expect(step({ search: '?id=abc', project: 'Game' })).toEqual({});
    expect(projectOnPage('/loops', '?id=abc', 'Game')).toBeNull();
    expect(step({ search: '', prev: on('/loops', '?id=abc'), navigation: 'REPLACE', project: 'Game' })).toEqual({ search: 'project=Game' });
    expect(step({ pathname: '/tasks', search: '?task=T-1', project: 'Game' })).toEqual({});
  });

  it("doesn't take the project Chat falls back to for a pick", () => {
    expect(step({ pathname: '/chat', search: '?project=Game', prev: on('/chat', ''), navigation: 'REPLACE' })).toEqual({ save: 'project=Game' });
    expect(step({ pathname: '/chat', saved: 'project=Game&thread=t1' })).toEqual({ search: 'project=Game&thread=t1' });
    expect(step({ pathname: '/chat', search: '?project=Game&q=hi' })).toEqual({ project: 'Game' });
  });

  it('applies "no project" only where a page can show it', () => {
    expect(step({ pathname: '/tests', project: NO_PROJECT })).toEqual({ search: 'project=%28no+project%29' });
    expect(step({ pathname: '/loops', project: NO_PROJECT })).toEqual({});
    expect(projectOnPage('/loops', '', NO_PROJECT)).toBeNull();
  });

  it('remembers the filters of tabs without a project as before', () => {
    expect(step({ pathname: '/agents', saved: 'q=x', project: 'Game' })).toEqual({ search: 'q=x' });
    expect(step({ pathname: '/agents', search: '?q=y', prev: on('/agents', ''), navigation: 'REPLACE' })).toEqual({ save: 'q=y' });
  });

  it('changes the open page when picked in the header', () => {
    expect(searchForProject('/tasks', '?project=Old&group=S1&view=metrics', 'Game')).toBe('view=metrics&project=Game');
    expect(searchForProject('/loops', '?project=Old&id=abc', null)).toBe('');
    expect(searchForProject('/bottlenecks', '?id=report', 'Game')).toBe('id=report&project=Game');
    expect(searchForProject('/agents', '?q=x', 'Game')).toBeNull();
  });

  it('keeps the last four picked, latest first, each once', () => {
    expect(withRecent(['b', 'a'], 'a')).toEqual(['a', 'b']);
    expect(withRecent(['d', 'c', 'b', 'a'], 'e')).toEqual(['e', 'd', 'c', 'b']);
    expect(withRecent(['Twisted Vanworld'], 'TwistedVanworld')).toEqual(['TwistedVanworld']);
    expect(withRecent(['a'], null)).toEqual(['a']);
    expect(withRecent(['a'], NO_PROJECT)).toEqual(['a']);
  });

  it("counts one project's, by the name a page would show", () => {
    expect(countIn({ 'Twisted Vanworld': 2, Game: 4 }, 'TwistedVanworld')).toBe(2);
    expect(countIn({ 'agent-manager': 1, 'Agent Manager Delux': 5 }, 'agent-manager')).toBe(1);
    expect(countIn({ Game: 4 }, 'Other')).toBe(0);
  });

  it('puts the recent ones on top, and only those there are', () => {
    expect(splitRecent(['a', 'b', 'c'], ['c', 'gone', 'a'])).toEqual({ recent: ['c', 'a'], rest: ['b'] });
  });

  it('knows a project by any spelling', () => {
    expect(spelledAs('TwistedVanworld', ['Twisted Vanworld'])).toBe('Twisted Vanworld');
    expect(spelledAs('agent-manager', ['Agent Manager Delux'])).toBe('Agent Manager Delux');
    expect(spelledAs('Other', ['Game'])).toBe('Other');
    expect(mergeProjects(['agent-manager', 'b'], ['B', 'Agent Manager Delux', NO_PROJECT, 'a'])).toEqual(['a', 'Agent Manager Delux', 'agent-manager', 'b'].sort((x, y) => x.localeCompare(y)));
  });
});

describe('a renamed project', () => {
  const list = [{ from: 'Old Game', to: 'New' }];
  it('is found by links from before, on pages that filter by it', () => {
    expect(searchRenamed('/tasks', '?project=old+game&view=metrics', list)).toBe('project=New&view=metrics');
    expect(searchRenamed('/feedback', '?game=Old+Game', list)).toBe('game=New');
    expect(searchRenamed('/tasks', '?project=New', list)).toBeNull();
    expect(searchRenamed('/settings', '?project=Old+Game', list)).toBeNull();
  });
  it('is the pick and a recent one by its new name', () => {
    setSiteProject('Old Game');
    setRenamedProjects(list);
    expect(siteProject()).toBe('New');
    setSiteProject('Old Game');
    expect(siteProject()).toBe('New');
    setSiteProject(null);
  });
});
