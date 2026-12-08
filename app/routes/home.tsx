import { Link } from 'react-router';
import { Shell } from '../components/Shell';

const steps = [
  ['01', 'Ideation', 'Identify valuable AI opportunities'],
  ['02', 'Discovery', 'Understand workflows, data and outcomes'],
  ['03', 'Design & Build', 'Develop secure agents and integrations'],
  ['04', 'Deployment', 'Test, launch and enable adoption'],
  ['05', 'Support', 'Maintain, monitor and troubleshoot'],
  ['06', 'Optimization', 'Improve reliability and results'],
] as const;

export default function Home() {
  return (
    <Shell>
      <section className="hero">
        <div className="container hero-inner">
          <p className="eyebrow">Intelligent automation. Real business outcomes.</p>
          <h1>
            <span className="hero-accent">From AI idea</span>
            <span className="hero-title">to lasting business impact.</span>
          </h1>
          <p className="hero-lead">
            We help organizations discover opportunities, design and build AI agents, deploy them into real
            workflows, and support them long after launch.
          </p>
          <div className="hero-actions">
            <Link className="btn" to="/ai-simulation">
              Try AI Simulation
            </Link>
            <Link className="btn secondary" to="/contact">
              Start a conversation
            </Link>
          </div>
        </div>
      </section>
      <section className="page">
        <div className="container">
          <article className="card home-simulation">
            <span className="eyebrow">AI Simulation</span>
            <h2>Discover how AI can improve your business</h2>
            <p>
              Use the AI Simulation to describe your business, goals, and challenges. A discovery agent asks
              clarifying questions and shows how Nu-Portals can help with AI agents, workflow automation, and
              custom software.
            </p>
            <p><Link className="btn" to="/ai-simulation">Open AI Simulation</Link></p>
          </article>
          <h2>Full-lifecycle AI Agent services</h2>
          <p>Deployment is a milestone. Support is a commitment.</p>
          <div className="cards cards-home">
            {steps.map(([n, title, body]) => (
              <article className="card" key={n}>
                <span className="eyebrow">{n}</span>
                <h3>{title}</h3>
                <p>{body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>
    </Shell>
  );
}
