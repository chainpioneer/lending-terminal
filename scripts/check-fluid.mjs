// Offline regression check; resolver responses captured via mainnet multicall at the fixture block.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directory = await mkdtemp(join(tmpdir(), 'fluid-check-'))
try {
  const outfile = join(directory, 'check.mjs')
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import assert from 'node:assert/strict';
        import { Interface } from 'ethers';
        import Abi from './node_modules/ethcall/dist/abi.js';
        import fixture from './scripts/fixtures/fluid-onchain.json';
        import vault24Fixture from './scripts/fixtures/fluid-vault24.json';
        import lendingFixture from './scripts/fixtures/fluid-lending.json';
        import lendingAbi from './abi/FluidLendingResolver.json';
        import dexAbi from './abi/FluidDexResolver.json';
        import { Contract } from 'ethcall';
        import { CHAIN_CONF, Chains } from './src/constants/constants';
        import { parseFluidPositions, applyFluidPositions, fluidDexAddresses, fluidVaultResolverAbi as vaultAbi,
          buildFluidMarkets } from './src/logic/processFluid';
        import { assetFilterKey, marketAssets } from './src/logic/helpers';
        import { formatApr } from './src/utils/formatting';
        import { linkToPool, linkToExplorer, platformImgSrc } from './src/utils/chainMappings';
        import { createLoadContext } from './src/logic/loadContext';
        import { revertStrategies, revertQuote } from './src/logic/processRevert';
        import { portfolioSummary } from './src/logic/portfolioSummary';
        import { portfolioAllocation } from './src/logic/portfolioAllocation';
        import load from './src/logic/load';
        import { setCallHandler, recordedCalls } from './src/provider/provider';
        const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b);
        // Exercise the same ABI decoding as ethcall, including named nested tuples and signed rates.
        const decode = (abi, name, values) => Abi.decode(name, abi.find(a => a.name === name).outputs,
          new Interface(abi).encodeFunctionResult(name, values));
        const raw = fixture.positions.map(p => decode(vaultAbi, 'positionByNftId', p).map(v => v.toObject(true)));
        const vault24Data = decode(vaultAbi, 'positionByNftId', vault24Fixture.position);
        const [vault24] = parseFluidPositions([vault24Data], {});
        assert.equal(vault24.vault, '24');
        assert.equal(vault24.healthFactor, '1.347');
        assert.equal(vault24Data[1].vault, '0x991416539E9DA46db233bCcbaEA38C4f852776D4');
        assert.equal(vault24.supply[0].asset, 'ETH');
        assert.equal(vault24.borrow[0].asset, 'WBTC');
        close(vault24.supply[0].amount, Number(vault24Data[0].supply) / 1e18);
        close(vault24.borrow[0].amount, Number(vault24Data[0].borrow) / 1e8);
        close(vault24.equity, vault24.supply[0].amount * 1000 - vault24.borrow[0].amount * 50000);
        const dexes = Object.fromEntries(Object.entries(fixture.dexes).map(([address, data]) =>
          [address, decode(dexAbi, 'getDexEntireData', [data])[0].toObject(true)]));
        const resolver = new Contract(CHAIN_CONF.MAINNET.fluid.vaultResolver, vaultAbi);
        assert.equal(resolver.positionsByUser(raw[0][0].owner).name, 'positionsByUser');
        const byUser = decode(vaultAbi, 'positionsByUser', [fixture.positions.map(p => p[0]), fixture.positions.map(p => p[1])]);
        const emptyUser = decode(vaultAbi, 'positionsByUser', [[], []]);
        const dexResolver = new Contract(CHAIN_CONF.MAINNET.fluid.dexResolver, dexAbi);
        assert.equal(dexResolver.getDexEntireData(Object.keys(dexes)[0]).name, 'getDexEntireData');
        const vaults = [...fixture.positions, vault24Fixture.position].map(([,v]) =>
          decode(vaultAbi, 'getVaultEntireData', [v])[0]);
        assert.deepEqual(vaults.map(v => v.vault).sort(), [...CHAIN_CONF.MAINNET.fluid.vaults].sort());
        assert.deepEqual(fluidDexAddresses(vaults).sort(), Object.keys(dexes).sort());
        assert.equal(fluidDexAddresses([...vaults, ...vaults]).length, Object.keys(dexes).length);
        const positions = parseFluidPositions(raw, dexes);
        assert.equal(positions.length, 4);
        assert.deepEqual(positions.map(p => p.healthFactor), ['7.182', '4.034', '1.774', '3.096']);
        assert.deepEqual(positions.map(p => [p.supply.length, p.borrow.length]), [[1,1],[2,1],[1,2],[2,2]]);
        const real = positions[0];
        assert.equal(raw[0][1].vault, '0xF140Ea1C1D657EaaB802FF7626dC220cD4007CE7');
        close(real.supply[0].amount, Number(raw[0][0].supply) / 1e6);
        close(real.borrow[0].amount, Number(raw[0][0].borrow) / 1e8);
        for (const p of positions) {
          const value = legs => legs.reduce((sum,l) => sum + l.usd,0);
          const income = legs => legs.reduce((sum,l) => sum + l.usd*l.apr/36500,0);
          close(p.equity, value(p.supply)-value(p.borrow));
          close(p.daily, income(p.supply)-income(p.borrow));
        }
        const [nft, vault] = raw[0];
        const testVault = { ...vault, exchangePricesAndRates: { supplyRateVault: 1000n, borrowRateVault: 2000n } };
        const testNft = { ...nft, owner:'alice', supply:1000000000n, borrow:1000000n };
        const [position] = parseFluidPositions([[testNft, testVault]], {});
        close(position.equity, 500);
        close(position.daily, 0);
        // 1000 USDC, 0.01 WBTC: oracle values collateral at 0.02 WBTC; 80% threshold gives HF 1.6.
        const riskVault = { ...testVault, configs: { liquidationThreshold:8000n, oraclePriceLiquidate:2n*10n**24n, oraclePriceOperate:9n*10n**24n } };
        const health = overrides => parseFluidPositions([[{...testNft,...overrides},riskVault]], {})[0].healthFactor;
        assert.equal(health({}), '1.600');
        assert.equal(health({borrow:1600000n}), '1.000');
        assert.equal(health({borrow:2000000n}), '0.800');
        assert.equal(health({borrow:0n}), '∞');
        assert.equal(health({supply:0n}), '0.000');
        assert.equal(parseFluidPositions([[testNft,{...riskVault,configs:{...riskVault.configs,oraclePriceLiquidate:0n}}]], {})[0].healthFactor, '—');
        assert.deepEqual(parseFluidPositions([], {}), []);
        assert.deepEqual(parseFluidPositions([[{...testNft,supply:0n,borrow:0n},testVault]], {}), []);
        assert.deepEqual(parseFluidPositions([[{...testNft,borrow:0n},testVault]], {})[0].borrow, []);
        assert.throws(() => parseFluidPositions([[{...testNft,supply:-1n},testVault]], {}));
        assert.throws(() => parseFluidPositions([raw[1]], {}), /Missing Fluid DEX/);
        const unknown = { ...testVault, constantVariables: { ...vault.constantVariables, supplyToken: {token0:'0x0000000000000000000000000000000000000001'} } };
        assert.throws(() => parseFluidPositions([[testNft,unknown]], {}), /Unknown Fluid asset/);
        // A negative smart-debt vault rate reduces debt cost; share balances are already interest-adjusted.
        const smartVault = { ...raw[2][1], exchangePricesAndRates: { supplyRateVault:0n, borrowRateVault:-1000n } };
        const smartDexAddress = smartVault.constantVariables.borrow;
        const smartDex = { ...dexes[smartDexAddress], dexState: { token0PerBorrowShare:500000000n, token1PerBorrowShare:500000000n },
          limitsAndAvailability: {liquidityTokenData0:{borrowRate:200n},liquidityTokenData1:{borrowRate:300n}} };
        const smart = parseFluidPositions([[{...raw[2][0],supply:0n,borrow:10n**18n},smartVault]], {...dexes,[smartDexAddress]:smartDex})[0];
        assert.deepEqual(smart.borrow.map(l => l.amount), [500,500]);
        assert.deepEqual(smart.borrow.map(l => l.apr), [-8,-7]);
        const ctx = createLoadContext();
        ctx.cumulativeValuesByChains.MAINNET = {};
        ctx.chainAggregatedStats.MAINNET = { newUserSuppliedUsd: 0, oldDailyEarningsUsd: 0, maxDailyEarningsUsd: 0, currentAPR: 0, maxAPR: 0, usd: 0 };
        const wallets = [position, { ...position, user: 'bob', id: 'second' }];
        const debts = applyFluidPositions(ctx, wallets);
        const [market] = buildFluidMarkets([testVault], {}, wallets);
        assert.equal(market.suppliedBN, 2000000000n);
        assert.equal(market.suppliedUsd, 2000);
        close(market.earningsOldUsd, 200 / 365);
        assert.equal(market.aprNew, 10);
        assert.equal(market.borrow[0].apr, 20);
        assert.equal(market.tvlUsd, Number(vault.totalSupplyAndBorrow.totalSupplyVault) / 1e6);
        assert.equal(ctx.suppliedByChainByBorrowableByUser.MAINNET[market.borrowable].bob.amount, 1000);
        assert.equal(linkToPool(market), 'https://fluid.io/1/stats/vaults?id=101');
        assert.equal(linkToExplorer(market), 'https://etherscan.io/address/' + vault.vault);
        assert.match(platformImgSrc(market.platform), /fluid/);
        assert.equal(ctx.cumulativeValuesByAsset.USDC.newUserSuppliedUsd, 2000);
        assert.equal(ctx.cumulativeValuesByChains.MAINNET.USDC.newUserSupplied, 2000);
        assert.equal(ctx.suppliedByUser.alice, 1000);
        assert.equal(ctx.suppliedByChainByAssetByUser.MAINNET.USDC.bob.amount, 1000);
        close(ctx.chainAggregatedStats.MAINNET.oldDailyEarningsUsd, 200 / 365);
        assert.equal(debts.WBTC.usd, 1000);
        assert.deepEqual(portfolioSummary(ctx, wallets), { protocols: 1, chains: 1, assets: 2, positions: 2 });
        const allocation = portfolioAllocation(ctx.suppliedByAssetByUser, {}, [debts]);
        assert.equal(allocation.find(x => x.label === 'BTC').debtUsd, 1000);
        // Run the real loader with deterministic RPC replies to check batch offsets and completion timing.
        const [revertVault] = CHAIN_CONF.MAINNET.revert.vaults;
        const otherVault = CHAIN_CONF.ARBITRUM.revert.vaults[0];
        for (const conf of Object.values(CHAIN_CONF)) {
          Object.assign(conf, { borrowables: [], staking: {}, compoundBorrowings: [], aaveLendingPool: '', morpho: undefined, spark: undefined, revert: undefined, extra: undefined });
        }
        const wallet = nft.owner.toLowerCase();
        const secondWallet = '0x0000000000000000000000000000000000000001';
        const lending = CHAIN_CONF.MAINNET.fluid;
        const details = lendingFixture.details.map(v => decode(lendingAbi, 'getFTokenDetails', [v])[0]);
        assert.deepEqual(lending.fTokens, details.map(t => t.tokenAddress));
        const [usdc, , gho, , wst] = details;
        const reward = { type:'supply', rate:'141', endTime:1700000001000, token:{address:gho.asset}, metadata:{source:'merkl', restricted:false} };
        const rates = details.map(t => ({
          address: t.tokenAddress.toLowerCase(), assetAddress: t.asset.toLowerCase(),
          asset: t === wst ? { stakingApr:'332' } : {},
          rewards: t === gho ? [reward, {...reward, endTime:1700000000000}, {...reward, token:{address:usdc.asset}},
            {...reward, metadata:{source:'merkl', restricted:true}}, {...reward, token:{address:1}}] : null,
          totalRate: '99999', // Rates for the lending protocol itself must come from the chain.
        }));
        let withLending = false;
        // Metric WETH/USDC, Ethereum block 26723665. Both positions use bins -2 and 1.
        const metric = CHAIN_CONF.MAINNET.metric;
        const provider = '0x27BE1f587B23a1a4776E0E26Fa7e9f5EEd8eC459';
        const metricShares = {
          '834350183432447991468547': [915846456126745094n, 1226039844746773562n],
          '314299717585091165636038': [9158501191535563385640n, 12262231648618205865330n],
        };
        const rows = Object.keys(metricShares).map(salt => ({
          poolAddress: metric.pool, provider, salt, bins: [{binIdx:'-2'}, {binIdx:'1'}],
          token0Amount: '0', token1Amount: '0', // Only on-chain balances count.
        }));
        const underlying = [1000n*10n**6n, 1234567n, 500n*10n**18n, 12n*10n**18n, 2n*10n**18n, 3n*10n**18n];
        const balances = {
          '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48': [12500000n, 1250000n], // Mainnet USDC
          '0xaf88d065e77c8cC2239327C5EDb3A432268e5831': [3000000n, 0n], // Arbitrum USDC
          '0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8': [4000000n, 0n], // Arbitrum USDC.e
          '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2': [2n * 10n**18n, null], // Failed WETH read precedes USDC
        };
        setCallHandler((call, chain, block) => {
          const address = call.contract?.address;
          if (address === revertVault || address === otherVault) {
            if (call.name === 'asset') return chain === Chains.ARBITRUM ? '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' : usdc.asset;
            if (call.name === 'interestRateModel') return address === revertVault ? 'model1' : 'model2';
            if (call.name === 'balanceOf') return 365000000n;
            if (call.name === 'reserveFactorX32') return address === revertVault ? 429496729n : 0n;
            if (call.name === 'maxDeposit') return 500000000n;
            // 10% annualized over the previous hour.
            const exchangeRate = block === 100000 ? 2n**96n : 2n**96n * 87600n / 87601n;
            if (call.name === 'vaultInfo') return address === revertVault
              ? [900000000n, 940000000n, 50000000n, 10000000n, 0n, exchangeRate]
              : [800000000n, 990000000n, 200000000n, 10000000n, 0n, exchangeRate];
          }
          if (call.name === 'kinkX64') {
            assert.ok(address === 'model1' || address === 'model2');
            return address === 'model1' ? 0xe666666666666666n : 0xd99999999999999an;
          }
          if (call.name === 'baseRatePerSecondX64') return 0n;
          if (call.name === 'multiplierPerSecondX64') return 75990465991n;
          if (call.name === 'jumpMultiplierPerSecondX64') return address === 'model1' ? 1753626138271n : 1169084092181n;
          if (call.contract?.address === metric.dataProvider) {
            assert.equal(call.params[0], metric.pool);
            const bin = call.params.at(-1);
            assert.ok(bin === -2 || bin === 1);
            if (call.name === 'binState') return bin === -2 ? [0n, 68707090521901366049623n] : [43526555222090454075n, 0n];
            if (call.name === 'binTotalShares') return bin === -2 ? 62925397066347706283279n : 84182742538292897908319n;
            assert.equal(call.name, 'positionBinShares');
            assert.equal(call.params[1], provider.toLowerCase());
            return metricShares[call.params[2]][bin === -2 ? 0 : 1];
          }
          if (call.name === 'getFTokenDetails' || call.name === 'getUserPosition') {
            assert.equal(chain, Chains.MAINNET);
            assert.equal(call.contract.address, lending.lendingResolver);
            const index = lending.fTokens.indexOf(call.params[0]);
            if (call.name === 'getFTokenDetails') return details[index];
            const balance = !withLending ? 0n : call.params[1] === wallet ? underlying[index] : index === 0 ? 50000000n : 0n;
            return decode(lendingAbi, 'getUserPosition', [[balance*8n/10n,balance,999999999n,0n]])[0];
          }
          if (call.name === 'positionsByUser') return call.params[0] === wallet ? byUser : emptyUser;
          if (call.name === 'getVaultEntireData') return vaults.find(v => v.vault === call.params[0]) ?? null;
          if (call.name === 'getDexEntireData') return dexes[call.params[0]];
          if (call.name === 'ethBalance') return chain === Chains.MAINNET && call.params[0] === wallet ? 10n**18n : 0n;
          if (call.name === 'balanceOf') {
            const amounts = balances[call.contract.address];
            return amounts ? amounts[call.params[0] === wallet ? 0 : 1] : 0n;
          }
          throw new Error('Unexpected RPC call ' + call.name);
        });
        const originalLog = console.log;
        const originalWarn = console.warn;
        const originalFetch = globalThis.fetch;
        console.log = () => {};
        const requests = [];
        const metricRequests = [];
        const fetchRates = async url => {
          if (url.startsWith('https://api.metric.xyz/')) {
            metricRequests.push(url);
            return { ok:true, json:async () => url.includes(provider.toLowerCase())
              ? [...rows, rows[0], {poolAddress:secondWallet}] : [] };
          }
          requests.push(url);
          return { ok:true, json:async () => ({data:rates}) };
        };
        globalThis.fetch = fetchRates;
        try {
          const result = await load([wallet, secondWallet], chain => {
            if (chain === Chains.MAINNET) assert.ok(recordedCalls.some(b => b.calls.some(c => c.name === 'getDexEntireData')));
          });
          assert.equal(result.fluidPositions.length, 4);
          assert.ok(result.fluidPositions.every(p => p.user === wallet));
          assert.deepEqual(requests, [lending.lendingTokensUrl]);
          assert.equal(metricRequests.length, 2);
          assert.equal(result.metricUnavailable, false);
          assert.equal(result.goodPools.length, 11);
          assert.deepEqual(result.fluidLending, []);
          assert.equal(result.goodPools.filter(p => p.suppliedBN > 0n).length, 4);
          assert.deepEqual(result.poolPlatforms, ['Fluid']);
          assert.deepEqual(result.poolChains, [Chains.MAINNET]);
          assert.deepEqual(result.poolAssets.sort(), ['ETH','USDC','USDT','GHO','USDtb','WBTC','cbBTC','wstETH'].sort());
          assert.deepEqual(['DAI', 'XDAI', 'sDAI'].map(assetFilterKey), ['DAI', 'DAI', 'sDAI']);
          assert.deepEqual(result.portfolioSummary, portfolioSummary(createLoadContext(), positions));
          const pair = result.goodPools.find(p => p.vault === '44');
          assert.deepEqual(marketAssets(pair), ['wstETH', 'ETH']);
          assert.deepEqual(pair.borrow.map(l => l.asset), ['wstETH', 'ETH']);
          const shares = vaults[3].totalSupplyAndBorrow.totalSupplyVault;
          const dex = dexes[vaults[3].constantVariables.supply];
          const usd0 = Number(shares * dex.dexState.token0PerSupplyShare / 10n**18n) / 1e18 * 1200;
          const usd1 = Number(shares * dex.dexState.token1PerSupplyShare / 10n**18n) / 1e18 * 1000;
          close(pair.tvlUsd, usd0 + usd1);
          close(pair.aprNew, (usd0 * positions[3].supply[0].apr + usd1 * positions[3].supply[1].apr) / (usd0+usd1));
          assert.equal(formatApr(pair.aprNew), '1.28%');
          assert.equal(formatApr(result.goodPools.find(p => p.vault === '52').aprNew), '<0.01%');
          close(pair.suppliedUsd, positions[3].supply.reduce((sum,leg) => sum + leg.usd, 0));
          close(result.suppliedByChainByBorrowableByUser.MAINNET[pair.borrowable][wallet].usd, pair.suppliedUsd);
          assert.ok(result.goodPools.every((p,i,all) => !i || p.aprNew <= all[i-1].aprNew));
          close(Number(result.totalDeposited), Number(positions.reduce((sum,p) => sum+p.equity,0).toFixed(2)));
          close(result.netDailyEarningsUsd, positions.reduce((sum,p) => sum+p.daily,0));
          const fluidBatches = recordedCalls.filter(b => b.calls.some(c => /positionsByUser|getDexEntireData|getVaultEntireData/.test(c.name)));
          assert.equal(fluidBatches.length, 3);
          assert.equal(recordedCalls.filter(b => b.chain === Chains.MAINNET).length, 4);
          assert.equal(fluidBatches[0].calls.filter(c => c.name === 'positionsByUser').length, 2);
          assert.deepEqual(fluidBatches[1].calls.map(c => c.params[0]), [vault24Data[1].vault]);
          assert.ok(fluidBatches.every(b => b.chain === Chains.MAINNET && b.block === 100000));
          const calls = fluidBatches.flatMap(b => b.calls);
          assert.equal(calls.filter(c => c.name === 'getFTokenDetails').length, 6);
          assert.equal(calls.filter(c => c.name === 'getUserPosition').length, 12);
          assert.equal(calls.filter(c => c.name === 'getVaultEntireData').length, 1);
          assert.equal(calls.filter(c => c.name === 'getDexEntireData').length, Object.keys(dexes).length);
          // With all borrowables disabled, every configured token must still be queried once per wallet.
          for (const [chain, conf] of Object.entries(CHAIN_CONF)) {
            const calls = recordedCalls.filter(b => b.chain === chain).flatMap(b => b.calls);
            for (const user of [wallet, secondWallet]) {
              const tokens = calls.filter(c => c.name === 'balanceOf' && c.params[0] === user);
              assert.deepEqual(tokens.map(c => c.contract.address).sort(), Object.keys(conf.assets).sort(), chain);
            }
          }
          assert.equal(result.idleBalancesByChain.MAINNET.USDC.amount, 13.75);
          assert.equal(result.idleBalancesByChain.ARBITRUM.USDC.amount, 7);
          assert.equal(result.idleBalancesByChain.MAINNET.ETH.amount, 3);
          assert.equal(result.idleBalancesByAssetByUser.USDC[wallet].amount, 19.5);
          assert.equal(result.idleBalancesByUser[secondWallet], 1.25);
          assert.equal(result.usd, '3020.75');
          const idleOnly = await load([secondWallet]);
          assert.deepEqual(idleOnly.fluidPositions, []);
          assert.equal(idleOnly.goodPools.length, 11);
          assert.ok(idleOnly.goodPools.every(p => p.suppliedBN === 0n && p.earningsOldUsd === 0 && p.tvlUsd > 0));
          assert.equal(idleOnly.portfolioSummary.positions, 0);
          assert.equal(idleOnly.goodPools.find(p => p.vault === '44').aprNew, pair.aprNew);
          assert.equal(idleOnly.cumulativeValuesByChains.MAINNET.USDC.newUserSupplied, 0);
          assert.equal(idleOnly.cumulativeValuesByAsset.USDC.newUserSupplied, 0);
          assert.equal(idleOnly.totalDeposited, '0.00');
          assert.equal(idleOnly.usd, '1.25');
          const beforeMetric = recordedCalls.length;
          const lp = await load([provider.toLowerCase(), secondWallet]);
          const batches = recordedCalls.slice(beforeMetric).filter(b => b.chain === Chains.MAINNET);
          assert.equal(batches.length, 4);
          assert.equal(batches.at(-1).calls.filter(c => c.contract?.address === metric.dataProvider).length, 8);
          assert.deepEqual(lp.metricPositions.map(p => p.supply.map(l => l.bn)), [
            [633921982080578n, 999996n], [6340167674590337953n, 9999999995n],
          ]);
          assert.deepEqual(lp.portfolioSummary, { protocols:1, chains:1, positions:2, assets:2 });
          const lpUsd = 10000.999991 + 6340.801596572419;
          assert.equal(lp.totalDeposited, lpUsd.toFixed(2));
          assert.equal(lp.netDailyEarningsUsd, 0);
          close(lp.suppliedByUser[provider.toLowerCase()], lpUsd);
          close(lp.chainAggregatedStats.MAINNET.newUserSuppliedUsd, lpUsd);
          close(lp.cumulativeValuesByAsset.USDC.newUserSupplied, 10000.999991);
          close(lp.cumulativeValuesByChains.MAINNET.ETH.newUserSuppliedUsd, 6340.801596572419);
          close(lp.portfolioAllocation.find(g => g.label === 'Stables').usd, 10000.999991 + Number(lp.usd));
          close(lp.portfolioAllocation.find(g => g.label === 'ETH').usd, 6340.801596572419);
          metricShares[rows[0].salt][0] = null;
          const incomplete = await load([provider.toLowerCase()]);
          assert.equal(incomplete.metricUnavailable, true);
          assert.deepEqual(incomplete.metricPositions, [lp.metricPositions[1]]);
          metricShares[rows[0].salt] = [0n, 0n];
          metricShares[rows[1].salt][0] = 0n;
          const oneSided = await load([provider.toLowerCase()]);
          assert.equal(oneSided.metricPositions.length, 1);
          assert.equal(oneSided.portfolioSummary.assets, 1);
          assert.equal(oneSided.totalDeposited, '6340.17');
          withLending = true;
          const lendingOnly = await load([secondWallet]);
          assert.equal(lendingOnly.totalDeposited, '50.00');
          assert.equal(lendingOnly.currentAPR, '4.11');
          assert.equal(lendingOnly.fluidLending.length, 1);
          assert.deepEqual(lendingOnly.portfolioSummary, { protocols: 1, chains: 1, assets: 1, positions: 1 });
          const mixed = await load([wallet, secondWallet]);
          assert.equal(mixed.fluidLending.length, 6);
          const pools = Object.fromEntries(mixed.fluidLending.map(p => [p.fToken,p]));
          for (const [i,t] of details.entries()) {
            const p = pools[t.symbol];
            assert.equal(p.borrowable, t.tokenAddress);
            assert.equal(p.deposits[wallet].bn, underlying[i]);
            assert.equal(linkToExplorer(p), 'https://etherscan.io/address/' + t.tokenAddress);
            assert.equal(linkToPool(p), 'https://fluid.io/1/lending/' + p.asset.toLowerCase() + '?mode=deposit');
          }
          assert.equal(pools.fUSDC.suppliedBN, 1050000000n);
          assert.equal(pools.fUSDC.supplied, 1050);
          assert.equal(pools.fUSDC.tvlUsd, Number(usdc.totalAssets)/1e6);
          assert.equal(pools.fUSDC.withdrawableUsd, Number(usdc.liquidityUserSupplyData.withdrawable)/1e6);
          assert.equal(pools.fWETH.asset, 'ETH');
          assert.equal(pools.fWETH.suppliedUsd, 3000);
          assert.equal(pools.fUSDT.supplied, 1.234567);
          assert.equal(pools.fUSDtb.asset, 'USDtb');
          assert.equal(pools.fUSDtb.suppliedUsd, 12);
          close(pools.fGHO.aprNew, 8.98);
          close(pools.fwstETH.aprNew, 3.35);
          close(pools.fWETH.aprNew, 1.96);
          const capital = 1050 + 1.234567 + 500 + 12 + 2400 + 3000;
          const daily = (1050*4.11 + 1.234567*4.11 + 500*8.98 + 12*4.86 + 2400*3.35 + 3000*1.96)/36500;
          const total = positions.reduce((sum,p) => sum+p.equity,capital);
          assert.equal(mixed.totalDeposited, total.toFixed(2));
          assert.equal(mixed.usd, result.usd);
          close(mixed.netDailyEarningsUsd, result.netDailyEarningsUsd + daily);
          assert.equal(mixed.currentAPR, ((mixed.netDailyEarningsUsd*36500)/total).toFixed(2));
          assert.equal(mixed.currentAPR, mixed.maxAPR);
          assert.equal(mixed.aprWithIdle, ((mixed.netDailyEarningsUsd*36500)/(total+Number(mixed.usd))).toFixed(2));
          assert.equal(mixed.portfolioSummary.protocols, 1);
          assert.equal(mixed.portfolioSummary.positions, result.portfolioSummary.positions + 6);
          close(mixed.chainAggregatedStats.MAINNET.newUserSuppliedUsd, result.chainAggregatedStats.MAINNET.newUserSuppliedUsd + capital);
          close(mixed.chainAggregatedStats.MAINNET.oldDailyEarningsUsd, result.chainAggregatedStats.MAINNET.oldDailyEarningsUsd + daily);
          close(mixed.cumulativeValuesByAsset.USDC.newUserSuppliedUsd, result.cumulativeValuesByAsset.USDC.newUserSuppliedUsd + 1050);
          close(mixed.cumulativeValuesByChains.MAINNET.GHO.currentAPR, 8.98);
          assert.equal(mixed.suppliedByUser[secondWallet], 50);
          assert.equal(mixed.suppliedByChainByBorrowableByUser.MAINNET[usdc.tokenAddress][secondWallet].amount, 50);
          const allocationUsd = r => r.portfolioAllocation.reduce((sum,g) => sum+g.usd,0);
          close(allocationUsd(mixed), allocationUsd(result) + capital);
          const warnings = [];
          console.warn = msg => warnings.push(msg);
          globalThis.fetch = async () => ({ok:false,status:503});
          const fallback = await load([wallet, secondWallet]);
          assert.equal(fallback.metricUnavailable, true);
          console.warn = originalWarn;
          assert.ok(warnings.includes('Using on-chain Fluid lending rates only'));
          assert.equal(fallback.totalDeposited, mixed.totalDeposited);
          close(fallback.netDailyEarningsUsd, mixed.netDailyEarningsUsd - (500*1.41+2400*3.32)/36500);
          assert.equal(fallback.fluidLending.filter(p => p.ratesUnavailable).length, 2);
          globalThis.fetch = fetchRates;
          withLending = false;
          // A failed optional market read must leave all wallet-discovered markets and balances intact.
          CHAIN_CONF.MAINNET.fluid.vaults = [secondWallet];
          const partial = await load([wallet]);
          assert.deepEqual(partial.goodPools.filter(p => p.collateral).map(p => p.vault).sort(), positions.map(p => p.vault).sort());
          assert.equal(partial.totalDeposited, result.totalDeposited);
          assert.equal(partial.netDailyEarningsUsd, result.netDailyEarningsUsd);
          // Two Revert models share batches with Fluid. Cash includes reserves, lender TVL excludes them.
          CHAIN_CONF.MAINNET.revert = { vaults: [revertVault, otherVault] };
          CHAIN_CONF.ARBITRUM.revert = { vaults: [otherVault] };
          const combined = await load([wallet, secondWallet]);
          const first = combined.goodPools.find(p => p.vault === revertVault);
          const second = combined.goodPools.find(p => p.vault === otherVault && p.chain === Chains.MAINNET);
          assert.equal(first.revert.idle, 13750000n);
          assert.equal(combined.goodPools.find(p => p.platform === 'REVERT' && p.chain === Chains.ARBITRUM).revert.idle, 3000000n);
          assert.deepEqual([first.kink, first.utilization, first.availableToDeposit, first.availableToDepositUsd],
            [90, 94.74, 50, 50]);
          assert.deepEqual([second.kink, second.utilization, second.availableToDeposit], [85, 80, 0]);
          assert.equal(first.tvl, 940);
          assert.equal(first.supplied, 730);
          assert.deepEqual([first.aprOld, first.aprNew, first.earningsOld, first.earningsNew, first.earningsNewUsd],
            [10, 22.08, 0.2, 0.4415, 0.44]);
          assert.deepEqual([second.aprOld, second.aprNew, second.earningsNew, second.earningsNewUsd],
            [10, 8.31, 0.1663, 0.17]);
          assert.equal(revertQuote(first.revert, first.suppliedBN, 50000000n).apr, 9.47); // At kink
          assert.equal(revertQuote(first.revert, 0n, 100000000n).apr, 8.59); // First deposit, below kink
          assert.equal(revertQuote(second.revert, second.suppliedBN, -100000000n).apr, 16.72); // Cross kink
          assert.equal(revertQuote(first.revert, 50000000n, -50000000n).daily, 0);
          assert.throws(() => revertQuote(first.revert, 0n, -1n), RangeError);
          assert.throws(() => revertQuote(first.revert, first.suppliedBN, -50000001n), RangeError);
          assert.throws(() => revertQuote(first.revert, 0n, 500000001n), RangeError);
          // Compare against getRatesPerSecondX64 on Ethereum for the same cash and debt.
          const market = { ...first.revert, debt: 689910632625n, balance: 35955895490n, maxDeposit: 4964045304935n };
          for (const [delta, supply] of [[0n,149116463580n],[50000000000n,60085648321n],[-10000000000n,173638396460n]]) {
            const net = supply * (2n**32n - 429496729n) / 2n**32n;
            const quote = revertQuote(market, 20000000000n, delta);
            close(quote.daily, Number(20000000000n + delta) * Number(net * 86400n) / 2**64);
          }
          // A larger budget can make the peak below the kink beat a partial withdrawal above it.
          const supplied = 75000000000n;
          assert.ok(revertStrategies(market, supplied).maximum.delta > 500000000000n);
          const limited = revertStrategies(market, supplied, 50000000000n).maximum;
          assert.ok(limited.delta < 0n && limited.delta > -market.balance);
          assert.equal(revertStrategies(market, 0n, 0n).maximum.delta, 0n);
          assert.equal(revertStrategies(market, 0n, 123456n).maximum.delta, 123456n);
          assert.equal(revertStrategies(market, 125000000000n).maximum.delta, -market.balance);
          assert.equal(revertStrategies({...market, debt: 0n}, supplied).maximum.delta, 0n);
          const split = revertStrategies(market, supplied, 50000000000n, 7).maximum;
          assert.ok(split.delta < limited.delta);
          assert.equal(split.inRevert + split.outside, 125000000000n);
          assert.equal(split.totalDaily, split.daily + Number(split.outside) * 7 / 36500);
          assert.equal((split.totalDaily / 1e6).toFixed(4), '59.7073');
          assert.equal((split.gain / 1e6).toFixed(4), '2.9746');
          const capped = revertStrategies({...market, maxDeposit: 1000000n}, 0n, 5000000n, 7).maximum;
          assert.equal(capped.outside, 4000000n);
          assert.equal(revertStrategies(market, 1000000n, 0n, 100).maximum.inRevert, 0n);
          assert.throws(() => revertStrategies(market, supplied, 0n, -1), RangeError);
          const position = 32767904430n;
          const budget = 72999000000n;
          const plans = revertStrategies(market, position, budget, 9, { riskPremium: 5, retain: 99 });
          const curve = plans.curve();
          assert.equal(curve[0].inRevert, 0n);
          assert.equal(curve.at(-1).inRevert, position + budget);
          for (const plan of [plans.current, plans.maximum, plans.adjusted, plans.efficient]) {
            assert.equal(curve.find(p => p.inRevert === plan.inRevert).totalDaily, plan.totalDaily);
          }
          for (const [i, p] of curve.entries()) {
            if (i) assert.ok(p.inRevert > curve[i - 1].inRevert);
            const outside = position + budget - p.inRevert;
            assert.equal(p.totalDaily, revertQuote(market, position, p.inRevert - position).daily + Number(outside) * 9 / 36500);
          }
          const zoomed = plans.curve(6);
          assert.equal(zoomed.at(-1).inRevert - zoomed[0].inRevert, (position + budget) / 6n);
          assert.ok(zoomed.length >= 201);
          for (const plan of [plans.current, plans.maximum, plans.adjusted, plans.efficient]) {
            assert.equal(zoomed.find(p => p.inRevert === plan.inRevert).totalDaily, plan.totalDaily);
          }
          const closeUp = plans.curve(64);
          assert.ok(closeUp.some(p => p.inRevert === plans.maximum.inRevert));
          assert.ok(!closeUp.some(p => p.inRevert === position));
          assert.equal(revertStrategies(market, 0n, 123456n).curve(4).at(-1).inRevert, 123456n);
          assert.equal(revertStrategies(market, 0n, 0n).curve(8).length, 1);
          assert.throws(() => plans.curve(0), RangeError);
          assert.equal(revertStrategies(market, 0n, 0n).curve().length, 1);
          assert.equal(plans.adjusted.delta, revertStrategies(market, position, budget, 14).maximum.delta);
          assert.equal(plans.adjusted.totalDaily, plans.adjusted.daily + Number(plans.adjusted.outside) * 9 / 36500);
          assert.equal((plans.efficient.totalDaily / 1e6).toFixed(4), '38.2849');
          assert.equal(revertStrategies(market, position, budget, 9, { retain: 60 }).efficient.inRevert, 0n);
          const forced = revertStrategies(market, position, budget, 9, { maxExposure: 30000000000n });
          assert.equal(forced.maximum.inRevert, 30000000000n);
          assert.ok(forced.maximum.gain < 0);
          assert.equal(forced.curve().at(-1).inRevert, position);
          assert.ok(forced.curve().every(p => p.aboveCap === (p.inRevert > 30000000000n)));
          assert.ok(forced.curve(8).some(p => p.aboveCap));
          assert.equal(revertStrategies(market, position, budget, 9, { maxExposure: 0n }).maximum.inRevert, 0n);
          for (const invalid of [{ riskPremium: -1 }, { retain: 101 }, { retain: NaN }, { maxExposure: 0n }]) {
            assert.throws(() => revertStrategies(market, supplied, budget, 9, invalid), RangeError);
          }
          // Exhaustively check small pools on both sides of the kink, including a nonzero base rate.
          for (const baseRateX64 of [0n, 11112345678n]) {
            const small = { ...market, debt: 900n, balance: 75n, maxDeposit: 1200n, baseRateX64 };
            for (const position of [0n, 60n, 150n, 700n]) {
              for (const apr of [0, 2.75, 7, 40]) {
                for (const retain of [0, 80, 99.5, 100]) {
                  const { maximum, adjusted, efficient } = revertStrategies(small, position, 1200n, apr,
                    { riskPremium: 5, maxExposure: 1300n, retain });
                  const target = maximum.totalDaily * (retain / 100);
                  assert.ok(efficient.totalDaily >= target);
                  for (let d = -75n; d <= 1200n && position + d <= 1300n; d++) {
                    if (position + d < 0n) continue;
                    const total = revertQuote(small, position, d).daily + Number(1200n - d) * apr / 36500;
                    assert.ok(total <= maximum.totalDaily + 1e-12);
                    assert.ok(total - Number(d) * 5 / 36500 <= adjusted.totalDaily - Number(adjusted.delta) * 5 / 36500 + 1e-12);
                    if (d < efficient.delta) assert.ok(total < target);
                  }
                }
              }
            }
          }
          close(combined.netDailyEarningsUsd, partial.netDailyEarningsUsd + 0.6);
          assert.equal(combined.fluidPositions.length, 4);
        } finally {
          console.log = originalLog;
          console.warn = originalWarn;
          globalThis.fetch = originalFetch;
        }
        console.log('Idle across all networks, multiple wallets, shared symbols and failed token reads: OK');
        console.log('Revert quotes, alternative APR, risk premium, exposure limits and minimum capital: OK');
        console.log('Metric LPs, shared bins, one-sided balances, allocation and API fallback: OK');
        console.log('Fluid markets and positions, empty wallets, T1-T4 shares, signed APR and portfolio accounting: OK');
        console.log('Fluid Lending: all six fTokens, mixed wallets, underlying units, rewards and API fallback: OK');
      `,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    outfile,
    plugins: [
      {
        name: 'fixed-prices',
        setup(build) {
          build.onLoad({ filter: /assetPrices\.ts$/ }, () => ({
            contents:
              'export const waitForPrices = async () => {}; export const getAssetPrice = asset => ({ WBTC: 50000, cbBTC: 50000, ETH: 1000, wstETH: 1200 }[asset] ?? 1);',
            loader: 'js',
          }))
          build.onLoad({ filter: /provider\/provider\.ts$/ }, () => ({
            contents: `
              let handler;
              export const recordedCalls = [];
              export const setCallHandler = fn => { handler = fn; };
              export const callWithTimeout = async (chain, calls, block) => {
                recordedCalls.push({ chain, calls, block });
                return calls.map(call => handler(call, chain, block));
              };
              export const tryWithTimeout = callWithTimeout;
              export const web3EthCall = async (_, method, [block]) => ({
                number: 100000n, timestamp: block === 'latest' ? 1700000000n : 1699996400n
              });
              export const getCurrentEthCallProvider = () => ({ getEthBalance: user => ({ name: 'ethBalance', params: [user] }) });
            `,
            loader: 'js',
          }))
        },
      },
    ],
  })
  execFileSync(process.execPath, [outfile], { stdio: 'inherit' })
} finally {
  await rm(directory, { recursive: true, force: true })
}
