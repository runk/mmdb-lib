import { strict as assert } from 'assert';
import ip from './ip';

describe('lib/ip', () => {
  describe('parse()', () => {
    describe('ipv4', () => {
      it('should successfully parse v4', () => {
        assert.deepStrictEqual(ip.parse('127.0.0.1'), [0x7f, 0x00, 0x00, 0x01]);
        assert.deepStrictEqual(
          ip.parse('10.10.200.59'),
          [0x0a, 0x0a, 0xc8, 0x3b]
        );
        assert.deepStrictEqual(ip.parse('0.0.0.0'), [0, 0, 0, 0]);
        assert.deepStrictEqual(
          ip.parse('255.255.255.255'),
          [255, 255, 255, 255]
        );
      });
    });

    describe('ipv6', () => {
      it('should parse complete address', () => {
        assert.deepStrictEqual(
          ip.parse('2001:0db8:85a3:0042:1000:8a2e:0370:7334'),
          [
            0x20, 0x1, 0xd, 0xb8, 0x85, 0xa3, 0, 0x42, 0x10, 0, 0x8a, 0x2e,
            0x03, 0x70, 0x73, 0x34,
          ]
        );
        assert.deepStrictEqual(
          ip.parse('2001:0db8:85a3:0000:0000:8a2e:0370:7334'),
          [
            0x20, 0x01, 0x0d, 0xb8, 0x85, 0xa3, 0x00, 0x00, 0x00, 0x00, 0x8a,
            0x2e, 0x03, 0x70, 0x73, 0x34,
          ]
        );
      });

      it('should parse two-part address', () => {
        assert.deepStrictEqual(
          ip.parse('2001:4860:0:1001::3004:ef68'),
          [
            0x20, 0x01, 0x48, 0x60, 0, 0, 0x10, 0x01, 0, 0, 0, 0, 0x30, 0x04,
            0xef, 0x68,
          ]
        );
        assert.deepStrictEqual(
          ip.parse('2001:db8:85a3::8a2e:370:7334'),
          [
            0x20, 0x01, 0x0d, 0xb8, 0x85, 0xa3, 0x00, 0x00, 0x00, 0x00, 0x8a,
            0x2e, 0x03, 0x70, 0x73, 0x34,
          ]
        );
      });

      it('should parse `::` in the end of address', () => {
        const expected = [
          0x20, 0x01, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        assert.deepStrictEqual(ip.parse('2001:200::'), expected);
        assert.deepStrictEqual(
          ip.parse('2001:0200:0000:0000:0000:0000:0000:0000'),
          expected
        );
      });

      it('should parse ipv4 with `::ffff`', () => {
        const expected = [
          0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 1, 2, 254, 216,
        ];
        assert.deepStrictEqual(ip.parse('::ffff:1.2.254.216'), expected);
        assert.deepStrictEqual(ip.parse('::ffff:0102:fed8'), expected);
        assert.deepStrictEqual(ip.parse('::ffff:102:fed8'), expected);
        assert.deepStrictEqual(
          ip.parse('0000:0000:0000:0000:0000:ffff:0102:fed8'),
          expected
        );
        assert.deepStrictEqual(
          ip.parse('0000:0000:0000:0000:0000:ffff:102:fed8'),
          expected
        );
      });

      it('should parse ipv4 with `::`', () => {
        const expected = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 64, 17, 254, 216];
        assert.deepStrictEqual(ip.parse('::64.17.254.216'), expected);
        assert.deepStrictEqual(ip.parse('::4011:fed8'), expected);
        assert.deepStrictEqual(
          ip.parse('0000:0000:0000:0000:0000:0000:4011:fed8'),
          expected
        );
      });

      it('should parse uppercase hex, all-zeros, and uncompressed embedded ipv4', () => {
        assert.deepStrictEqual(
          ip.parse('::'),
          [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
        );
        assert.deepStrictEqual(
          ip.parse('::1'),
          [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]
        );
        assert.deepStrictEqual(
          ip.parse('2001:0DB8:85A3::8A2E:0370:7334'),
          [
            0x20, 0x01, 0x0d, 0xb8, 0x85, 0xa3, 0x00, 0x00, 0x00, 0x00, 0x8a,
            0x2e, 0x03, 0x70, 0x73, 0x34,
          ]
        );
        assert.deepStrictEqual(
          ip.parse('1:2:3:4:5:6::7'),
          [0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0, 0, 0, 7]
        );
        assert.deepStrictEqual(
          ip.parse('1:2:3:4:5:6:192.0.2.1'),
          [0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 192, 0, 2, 1]
        );
      });

      it('should ignore zone IDs when parsing valid IPv6 addresses', () => {
        const cases = [
          [
            'fe80::1',
            [0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
            ['eth0', 'eth0:0', 'eth0:1', 'eth0::1', 'eth0.10', '1.2.3.4'],
          ],
          [
            '2001:db8:0:0:0:0:0:1',
            [0x20, 1, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
            ['eth0:0'],
          ],
          [
            '::ffff:192.0.2.1',
            [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 192, 0, 2, 1],
            ['eth0:0'],
          ],
          [
            'fe80::',
            [0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            ['eth0:1'],
          ],
        ] as const;

        for (const [address, expected, zones] of cases) {
          for (const zone of zones) {
            const input = `${address}%${zone}`;
            assert.strictEqual(ip.validate(input), true, input);
            assert.deepStrictEqual(ip.parse(input), expected, input);
          }
        }
      });

      it('should keep reading only the leading number of each part', () => {
        const address = [
          0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];

        for (const input of [
          '1.2.3.4',
          ' 1.2.3.4\n',
          '1.2.3.4/24',
          '1.2.3.4, 5.6.7.8',
          '1.2.3.4,5.6.7.8',
          '1.2.3.4 5',
          '1.2.3.4a5',
          '1.2.3.4.5',
        ]) {
          assert.deepStrictEqual(ip.parse(input), [1, 2, 3, 4], input);
        }
        for (const input of [
          '2001:db8::1',
          ' 2001:db8::1 ',
          '2001:db8::1/64',
          '2001:db8::1, a',
          '2001:db8::1,a',
          '2001:db8::1%a',
          '2001:db8::1/64%eth0:1',
        ]) {
          assert.deepStrictEqual(ip.parse(input), [...address, 1], input);
        }
      });

      it('should keep the result for malformed input', () => {
        assert.deepStrictEqual(ip.parse('1.2.3'), [1, 2, 3, NaN]);
        assert.deepStrictEqual(ip.parse('300.1.1.1'), [300, 1, 1, 1]);
        assert.deepStrictEqual(ip.parse('1..2.3'), [1, NaN, 2, 3]);
      });
    });
  });

  describe('bitAt()', () => {
    it('should return correct bit for given offset', () => {
      const address = Buffer.from([0x0a, 0x0a, 0xc8, 0x3b]);
      assert.strictEqual(ip.bitAt(address, 1), 0);
      assert.strictEqual(ip.bitAt(address, 10), 0);
      assert.strictEqual(ip.bitAt(address, 23), 0);
      assert.strictEqual(ip.bitAt(address, 31), 1);
      assert.strictEqual(ip.bitAt(address, 999), 0);
    });
  });

  describe('validate()', () => {
    it('should work fine for IPv4', () => {
      assert.strictEqual(ip.validate('64.4.4.4'), true);
      assert.strictEqual(ip.validate('64.4.4.boom!'), false);
      // @ts-expect-error
      assert.strictEqual(ip.validate(undefined), false);
      assert.strictEqual(ip.validate('kraken'), false);
    });

    it('should work fine for IPv6', () => {
      assert.strictEqual(ip.validate('2001:4860:0:1001::3004:ef68'), true);
      assert.strictEqual(ip.validate('::64.17.254.216'), true);
      assert.strictEqual(ip.validate('2001:4860:0:1001::3004:boom!'), false);
    });

    it('should reject malformed IPv6 addresses and zone IDs', () => {
      for (const input of [
        'fe80::1%',
        'fe80::1%eth0%1',
        'fe80::1::2%eth0',
        '::ffff:192.0.2.256%eth0',
      ]) {
        assert.strictEqual(ip.validate(input), false, input);
      }
    });
  });
});
