import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { InterconnectionProcedures } from '@/components/report/components/InterconnectionProcedures';

afterEach(cleanup);

describe('InterconnectionProcedures', () => {
  it('shows the matched procedure and marks inferred actors', () => {
    render(
      <InterconnectionProcedures
        procedures={[
          {
            operator_id: 'comed_il',
            operator_name: 'ComEd',
            state: 'IL',
            process_flow: [
              { order: 1, step: 'Apply', actor: 'customer', actor_inferred: true, source_url: 'javascript:alert(1)' },
            ],
            timeline: [{ level: 'Level 1', fee: null }],
            online_application_and_documentation: '1. FAQs, https://example.com/faq; 2. Apply Now, https://example.com/apply',
          },
        ]}
      />,
    );

    expect(screen.getByText('Distribution Interconnection Procedure: ComEd (IL)')).toBeInTheDocument();
    expect(screen.getByText('(inferred)')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.getAllByText('Not stated').length).toBeGreaterThan(0);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByText(/FAQs/)).not.toBeInTheDocument();
    expect(screen.getByText('Customer')).toBeInTheDocument();
    expect(screen.queryByText(/Source/)).not.toBeInTheDocument();
  });

  it('switches between utilities when the site overlaps more than one', () => {
    render(
      <InterconnectionProcedures
        procedures={[
          { operator_id: 'nyseg_and_rg_e_ny', operator_name: 'NYSEG', state: 'NY' },
          { operator_id: 'national_grid_ny', operator_name: 'National Grid', state: 'NY' },
        ]}
      />,
    );

    expect(screen.getByText(/overlaps more than one utility/)).toBeInTheDocument();
    expect(screen.getByText(/Procedure: NYSEG \(NY\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Procedure: National Grid/)).not.toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'National Grid' }), { button: 0 });
    expect(screen.getByText(/Procedure: National Grid \(NY\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Procedure: NYSEG/)).not.toBeInTheDocument();
  });

  it('says when nothing is on file for the utility serving the site', () => {
    render(<InterconnectionProcedures procedures={[]} />);
    expect(screen.getByText(/No interconnection procedure is on file for the utility serving this site/)).toBeInTheDocument();
  });

  it('says when the utility came from the coverage map or could not be identified', () => {
    const { rerender } = render(
      <InterconnectionProcedures
        source="coverage_map"
        procedures={[{ operator_id: 'pacific_gas_electric_ca', operator_name: 'PG&E', state: 'CA' }]}
      />,
    );
    expect(screen.getByText(/identified from the coverage map/)).toBeInTheDocument();

    rerender(<InterconnectionProcedures source="unidentified" procedures={[]} />);
    expect(screen.getByText(/could not be identified/)).toBeInTheDocument();
  });

  it('tells a failed lookup apart from an old report', () => {
    const { rerender } = render(<InterconnectionProcedures procedures={null} />);
    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();

    rerender(<InterconnectionProcedures />);
    expect(screen.getByText(/generated before/)).toBeInTheDocument();
  });
});
