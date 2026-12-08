import { describe, expect, it } from 'vitest'
import { parseOrdersCsv } from './orders-csv'
import { missingColumns } from '@/lib/domain/orders-clean'

const HEADER =
  'order_id,customer_name,phone,email,address,zone,appliance,issue,status,technician,scheduled_date,time_window,total_amount,paid,updated_at,notes'

describe('parseOrdersCsv', () => {
  it('keeps quoted commas, raw spacing and line numbers', () => {
    const csv = [
      '﻿' + HEADER,
      'TW-9001,Test Person,(202) 555-0101,,"1 Example Lane, Eastgate",A,dryer,x,Completed,Dev,"Sep 14, 2026",8-12,"178,00",TRUE,2026-09-14,"Note, with comma"',
      '',
      'tw-9002 ,  test  PERSON,202.555.0102,a@example.test,"2 Example Lane, Fenwick",,oven,y,done,,,,,,2026-09-15,',
    ].join('\r\n')
    const p = parseOrdersCsv(csv)
    expect(p.header).toEqual(HEADER.split(','))
    expect(missingColumns(p.header)).toEqual([])
    expect(p.rows).toHaveLength(2)
    expect(p.rows[0]).toMatchObject({
      address: '1 Example Lane, Eastgate',
      scheduled_date: 'Sep 14, 2026',
      total_amount: '178,00',
      notes: 'Note, with comma',
    })
    expect(p.rows[1]!.order_id).toBe('tw-9002 ')
    expect(p.rows[1]!.customer_name).toBe('  test  PERSON')
    expect(p.lines).toEqual([2, 4])
  })

  it('reports missing columns', () => {
    expect(missingColumns(['order_id', 'status'])).toContain('phone')
  })

  it('fails loudly on a row with the wrong number of fields', () => {
    expect(() => parseOrdersCsv(`${HEADER}\nTW-9001,only,three`)).toThrow()
  })
})
